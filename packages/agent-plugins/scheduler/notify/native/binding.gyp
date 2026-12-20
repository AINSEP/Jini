{
  "targets": [{
    "target_name": "scheduler-notify",
    "sources": ["notification.mm"],
    "xcode_settings": {
      "CLANG_ENABLE_OBJC_ARC": "YES",
      "OTHER_LDFLAGS": ["-framework Foundation", "-framework UserNotifications", "-framework ServiceManagement"],
      "MACOSX_DEPLOYMENT_TARGET": "13.0"
    }
  }]
}
