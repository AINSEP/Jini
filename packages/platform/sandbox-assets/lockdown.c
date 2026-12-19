// Linux x86-64 only. Node has no mount_setattr, capset or seccomp listener API.
// No untrusted input is processed between installing the filter and execve.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/capability.h>
#include <linux/filter.h>
#include <linux/mount.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/shm.h>
#include <sys/syscall.h>
#include <unistd.h>

#if !defined(__x86_64__) || defined(__ILP32__)
#error Unsupported lockdown ABI
#endif

static void require(int ok, const char *step) {
    if (!ok) {
        dprintf(2, "sandbox-lockdown: %s: %s\n", step, strerror(errno));
        _exit(125);
    }
}

static void seal(const char *path) {
    struct mount_attr attr = { .attr_set = MOUNT_ATTR_NOEXEC | MOUNT_ATTR_NOSUID | MOUNT_ATTR_NODEV };
    require(syscall(SYS_mount_setattr, AT_FDCWD, path, AT_RECURSIVE, &attr, sizeof attr) == 0, "mount_setattr");
}

static void drop_privileges(void) {
    require(prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0L, 0L, 0L) == 0, "ambient");
    for (int cap = 0; ; ++cap) {
        int present = prctl(PR_CAPBSET_READ, cap, 0L, 0L, 0L);
        if (present < 0 && errno == EINVAL && cap > CAP_LAST_CAP) break;
        require(present >= 0, "read bounding set");
        if (present) require(prctl(PR_CAPBSET_DROP, cap, 0L, 0L, 0L) == 0, "bounding set");
    }
    struct __user_cap_header_struct header = { .version = _LINUX_CAPABILITY_VERSION_3 };
    struct __user_cap_data_struct empty[2] = {0};
    require(syscall(SYS_capset, &header, empty) == 0, "capset");
    require(prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L) == 0, "no_new_privs");
}

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define RETURN(action) BPF_STMT(BPF_RET | BPF_K, action)
#define MATCH(nr, skip) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##nr, 0, skip)
#define REJECT RETURN(SECCOMP_RET_ERRNO | EPERM)
#define DENY(nr) MATCH(nr, 1), REJECT
#define DENY_BITS(mask) BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, mask, 0, 1), REJECT
#define CHECK_BITS(call, index, mask) MATCH(call, 3), LOAD(args[index]), DENY_BITS(mask), LOAD(nr)

static int listener(void) {
    struct sock_filter rules[] = {
        LOAD(arch), BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr), BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000U, 0, 1),
        RETURN(SECCOMP_RET_KILL_PROCESS), // x32 shares the audit arch
        MATCH(execve, 1), RETURN(SECCOMP_RET_USER_NOTIF),
        DENY(execveat), DENY(memfd_create), DENY(ptrace), DENY(userfaultfd),
        DENY(io_uring_setup), DENY(io_uring_enter), DENY(io_uring_register),
        DENY(socket), DENY(connect), DENY(process_vm_writev), DENY(pidfd_getfd),
        DENY(unshare), DENY(setns), DENY(personality), DENY(seccomp),
        MATCH(clone3, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS), // libc falls back to clone
        CHECK_BITS(clone, 0, CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWNET),
        MATCH(prctl, 3), LOAD(args[0]),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, PR_SET_SECCOMP, 0, 1), REJECT, LOAD(nr),
        CHECK_BITS(shmat, 2, SHM_EXEC),
        CHECK_BITS(mprotect, 2, PROT_EXEC),
        CHECK_BITS(pkey_mprotect, 2, PROT_EXEC),
        MATCH(mmap, 7), LOAD(args[2]),
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, PROT_EXEC, 0, 5),
        DENY_BITS(PROT_WRITE), LOAD(args[3]), DENY_BITS(MAP_ANONYMOUS),
        RETURN(SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = { .len = sizeof rules / sizeof *rules, .filter = rules };
    int fd = syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &program);
    require(fd >= 0, "seccomp");
    return fd;
}

// Fork AFTER installation so the listener never travels over a socket. The
// original process stays bwrap's direct child and preserves engine exit status.
static void supervise(int fd, int proof, pid_t engine) {
    struct seccomp_notif request = {0};
    require(ioctl(fd, SECCOMP_IOCTL_NOTIF_RECV, &request) == 0, "notification");
    require(request.pid == (unsigned)engine && request.data.nr == SYS_execve, "unexpected task");
    struct seccomp_notif_resp response = { .id = request.id, .flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE };
    require(ioctl(fd, SECCOMP_IOCTL_NOTIF_SEND, &response) == 0, "continue");
    char failure;
    require(read(proof, &failure, 1) == 0, "exec did not complete");
    // Never receive a second request. Closing wakes even an already queued exec.
    close(fd);
    _exit(0);
}

static void launch(char **argv) {
    int pipefd[2];
    require(pipe2(pipefd, O_CLOEXEC) == 0, "pipe");
    int fd = listener();
    pid_t engine = getpid();
    pid_t child = fork();
    require(child >= 0, "fork");
    if (!child) {
        close(pipefd[1]);
        supervise(fd, pipefd[0], engine);
    }
    close(fd);
    close(pipefd[0]);
    execve(argv[0], argv, environ);
    int error = errno;
    require(write(pipefd[1], "!", 1) == 1, "exec failed");
    errno = error;
    require(0, "engine execve");
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--probe")) {
        require(access("/dev/null", F_OK) < 0 && errno == ENOENT, "filesystem isolation");
        require(syscall(SYS_execve, "/", argv, environ) < 0 && errno == ENOSYS, "exec isolation");
        fputs("sandbox-probe-confined", stdout);
        return 0;
    }
    int i = 1;
    while (i < argc && argv[i][0] == '/') seal(argv[i++]);
    require(i + 1 < argc && !strcmp(argv[i], "--") && argv[i + 1][0] == '/', "arguments");
    drop_privileges();
    launch(argv + i + 1);
    return 125;
}
