import { describe, expect, it } from 'vitest';
import { classifyDeleteShell } from '../native-delete-policy.js';

const deletes = [
  // cloud storage
  'aws s3 rm s3://b/k', 'aws s3 rm s3://b --recursive', 'aws s3 rb s3://b --force', 'aws s3 sync . s3://b --delete',
  'aws --profile p --region r s3 rm s3://b/k', 'aws s3api delete-object --bucket b --key k',
  'aws s3api delete-objects --bucket b --delete file://d.json', 'aws s3api delete-bucket --bucket b',
  'gsutil rm gs://b/k', 'gsutil -m rm -r gs://b', 'gsutil rb gs://b', 'gcloud storage rm gs://b/k',
  'gcloud --project p storage buckets delete gs://b', 'gcloud alpha storage rm gs://b/k',
  'az storage blob delete -c c -n n', 'az storage blob delete-batch -s c', 'az storage container delete -n c',
  'rclone delete r:p', 'rclone deletefile r:p/f', 'rclone purge r:p', 'rclone rmdir r:p', 'rclone --config c.conf purge r:p',
  'wrangler r2 object delete b/k', 'wrangler r2 bucket delete b', 'npx wrangler@3 r2 bucket delete b',
  // containers
  'docker rm c', 'docker rm -f c', 'docker rmi i', 'docker container rm c', 'docker image rm i', 'docker volume rm v',
  'docker network rm n', 'docker volume remove v', 'docker system prune -af', 'docker container prune', 'docker image prune',
  'docker volume prune', 'docker network prune', 'docker builder prune', 'docker buildx prune', 'docker compose rm -sf',
  'docker compose down -v', 'docker compose down --volumes', 'docker compose -f c.yml down --rmi all',
  'docker --context prod compose -p x down -v', 'docker-compose down -v', 'podman rm c', 'podman rmi i',
  'podman volume rm v', 'podman system prune', 'podman compose down --volumes', 'docker -H tcp://h rm c',
  // clusters
  'kubectl delete pod p', 'kubectl -n ns delete deploy d', 'kubectl delete -f k.yaml', 'kubectl apply -f k --prune -l a=b',
  'kubectl apply --prune=true -f k', 'kubectl delete pod p --dry-run=none', 'oc delete project p', 'helm uninstall r',
  'helm delete r', 'helm -n ns uninstall r', 'helm del r', 'helm un r',
  // databases
  'dropdb app', 'dropdb -h host -U u app', 'mysqladmin -u root -p drop app',
  'psql -c "DROP TABLE users"', 'psql -d app -c "truncate users"', 'psql --command="DELETE FROM users WHERE id=1"',
  'psql -c"drop schema s cascade"', 'psql -c "delete from t"', 'psql -cdelete\\ from\\ t', 'psql -c "BEGIN; DROP TABLE t; COMMIT"',
  'psql -c "ALTER TABLE t DROP COLUMN c"', 'psql -c "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"',
  'psql -c "DO \\$\\$ BEGIN DROP TABLE t; END \\$\\$"', 'mysql -e "DROP DATABASE app"', 'mysql app --execute="DELETE FROM t"',
  'mysql app -e "DELETE t1 FROM t1 JOIN t2 ON t1.a = t2.a"', 'mariadb -e "TRUNCATE TABLE t"',
  'sqlite3 a.db "DELETE FROM t"', 'sqlite3 a.db "drop table t"', 'psql <<EOF\n\\c app\nDROP TABLE t;\nEOF',
  'mysql app <<\'EOF\'\n-- cleanup\nDELETE FROM t;\nEOF', 'sqlite3 a.db <<< "DELETE FROM t"',
  'echo "DROP TABLE t" | psql', 'echo -e "DROP TABLE t;" | mysql app', "printf '%s\\n' 'DROP TABLE t' | sqlite3 a.db",
  "cat <<'EOF' | psql\nDROP TABLE t;\nEOF", 'redis-cli FLUSHALL', 'redis-cli -n 1 flushdb', 'redis-cli -h h -a p DEL k',
  'redis-cli UNLINK k', 'echo FLUSHALL | redis-cli', 'mongosh --eval "db.users.drop()"',
  'mongosh app --eval "db.dropDatabase()"', 'mongosh --eval="db.u.deleteMany({})"', 'mongosh --eval "db.u.remove({})"',
  'prisma migrate reset', 'npx prisma migrate reset --force', 'rails db:drop', 'bin/rails db:reset', 'rake db:drop',
  'rake db:reset',
  // git
  'git reset --hard', 'git reset --hard HEAD~1', 'git -C sub reset -q --hard', 'git restore a', 'git restore .',
  'git restore -- a', 'git restore --source=HEAD~1 a', 'git restore -s HEAD~1 a', 'git restore --staged --worktree a',
  'git restore -SW a', 'git restore -W a', 'git restore -p',
  // wrappers, chains and substitutions
  'sudo docker rm c', 'env A=1 kubectl delete pod p', 'docker ps -aq | xargs docker rm', 'bash -c "aws s3 rm s3://b/k"',
  "sh -c 'cd x && git reset --hard'", 'ls && dropdb app', 'echo $(kubectl delete pod p)', 'timeout 5 helm uninstall r',
  'sudo -u postgres psql -c "DROP TABLE t"', 'echo "DROP TABLE t" | sudo -u postgres psql', 'redis-cli --scan | xargs redis-cli del',
  'DOCKER=docker; $DOCKER rm c', '/usr/local/bin/docker rm c',
];

const passes = [
  // cloud storage
  'aws s3 cp a s3://b/k', 'aws s3 ls', 'aws s3 sync . s3://b', 'aws s3 mv a s3://b/a', 'aws s3api get-object --bucket b --key k o',
  'aws s3 rm s3://b/k --dryrun', 'aws s3 sync . s3://b --delete --dryrun', 'gsutil cp a gs://b', 'gsutil ls',
  'gcloud storage cp a gs://b', 'gcloud storage buckets list', 'az storage blob list -c c', 'az storage blob delete-batch -s c --dryrun',
  'rclone copy a r:b', 'rclone ls r:', 'rclone purge r:p --dry-run', 'rclone delete r:p -n', 'rclone delete r:p -vn',
  'wrangler r2 object get b/k', 'wrangler deploy', 'wrangler deploy --dry-run',
  // containers
  'docker run --rm alpine true', 'docker ps', 'docker ps -a', 'docker images', 'docker build -t x .', 'docker volume ls',
  'docker compose down', 'docker compose down --remove-orphans -t 5', 'docker compose down --volumes=false',
  'docker compose up -d', 'docker compose run --rm web test', 'docker --dry-run compose down -v',
  'docker compose --dry-run rm', 'docker rm --help', 'docker-compose down', 'docker logs -v c', 'docker stop c',
  // clusters
  'kubectl get pods', 'kubectl apply -f k.yaml', 'kubectl apply --prune=false -f k', 'kubectl delete pod p --dry-run=client',
  'kubectl apply -f k --prune --dry-run=server', 'kubectl describe pod delete', 'kubectl logs delete', 'oc get pods',
  'helm list', 'helm upgrade --install r c', 'helm uninstall r --dry-run',
  // databases
  'psql -c "SELECT 1"', 'psql -c "INSERT INTO t VALUES (1)"', 'psql -c "UPDATE t SET a = 1"',
  'psql -c "CREATE TABLE t (a int REFERENCES p ON DELETE CASCADE)"', 'psql -c "CREATE TEMP TABLE t (a int) ON COMMIT DROP"',
  'psql -c "SELECT \'DROP TABLE t\'"', 'psql -c "SELECT * FROM log WHERE q = \'delete from\'"', 'psql -c "SELECT 1 -- drop table t"',
  'psql -c "ALTER TABLE t ALTER COLUMN c DROP NOT NULL"', 'psql -c "ALTER TABLE t ALTER COLUMN c DROP DEFAULT"',
  'mysql -e "SELECT TRUNCATE(1.55, 1)"', 'mysql -e "SELECT CASE WHEN a THEN TRUNCATE(a, 0) END FROM t"',
  'psql -d drop_db -c "SELECT deleted_at FROM t"', 'psql -f schema.sql', 'sqlite3 a.db ".schema"', 'sqlite3 a.db',
  'psql -U drop -d truncate', 'psql -h truncate.example -c "SELECT 1"', 'psql -f drop.sql', 'sqlite3 drop.db',
  'redis-cli --scan --pattern del', 'echo "SELECT 1" | psql', "grep 'DROP TABLE' file", 'grep "DELETE FROM" a.sql | wc -l', 'echo "DROP TABLE t"',
  'echo "dropdb app"', 'git commit -m "docker rm the old kubectl delete"', 'rg "redis-cli FLUSHALL"',
  'redis-cli GET del', 'redis-cli set k flushall', 'redis-cli ping', 'mongosh --eval "db.u.find()"',
  'mongosh --eval "db.u.find({ q: \'x.drop()\' })"', 'prisma migrate dev', 'prisma generate', 'rails db:migrate',
  'rake db:create', 'mysqladmin ping', 'mysqladmin create app', 'dropdb --help',
  // git
  'git restore --staged a', 'git restore -S a', 'git restore --help', 'git reset', 'git reset --soft HEAD~1',
  'git reset HEAD a', 'git checkout -- a',
  // other dry runs
  'rsync -a --delete --dry-run a/ b/', 'rsync -an --delete a/ b/',
  // wrappers
  'sudo docker ps', 'bash -c "kubectl get pods"', 'env A=1 aws s3 ls', 'ls | xargs docker inspect',
];

describe('which service and git commands ask', () => {
  it.each(deletes)('asks about %j', command => {
    expect(classifyDeleteShell(command).mode).toBe('raw-command');
  });
  it.each(passes)('passes %j', command => {
    expect(classifyDeleteShell(command)).toEqual({ mode: 'pass' });
  });
  it('still reads a filter value that starts with a dash as part of rsync', () => {
    expect(classifyDeleteShell("rsync -a --delete -f '- node_modules' a/ b/").mode).toBe('raw-command');
  });

  it.each([
    'rclone purge r:p -v', 'docker compose down -qv', 'docker compose down --volumes=true',
    'psql -c "/* cleanup */ DELETE FROM t"', 'psql -c "ALTER TABLE t ALTER COLUMN c DROP EXPRESSION"; dropdb t',
    'mysql -e "DELETE t1, t2 FROM t1 JOIN t2 ON t1.id=t2.id"',
  ])('retains the approval for %j', command => {
    expect(classifyDeleteShell(command).mode).toBe('raw-command');
  });

  it.each([
    'rclone purge r:p -vvn', 'docker compose down -qv=false', 'docker compose down --volumes=0',
    'psql -c "SELECT 1 /* DELETE FROM t */"', 'psql -c "ALTER TABLE t ALTER COLUMN c DROP IDENTITY"',
    'mongosh --eval "db.t.find({ q: `x.drop()` })"',
  ])('continues to pass %j', command => {
    expect(classifyDeleteShell(command)).toEqual({ mode: 'pass' });
  });
});
