#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <ServiceManagement/ServiceManagement.h>
#include <node_api.h>
#include <cmath>
#include <string>

static NSString * const Prefix = @"jini.scheduler:";
typedef void (^Reply)(id value, NSError *error);

static NSString *Identifier(NSString *key) {
  return [Prefix stringByAppendingString:key];
}

static NSArray *Keys(NSArray *identifiers) {
  NSMutableArray *keys = [NSMutableArray array];
  for (NSString *identifier in identifiers) {
    if ([identifier hasPrefix:Prefix]) [keys addObject:[identifier substringFromIndex:Prefix.length]];
  }
  return keys;
}

static void Add(UNUserNotificationCenter *center, NSDictionary *notice, Reply reply) {
  UNMutableNotificationContent *content = [UNMutableNotificationContent new];
  content.title = notice[@"title"];
  content.body = notice[@"body"];
  if (![notice[@"severity"] isEqual:@"low"]) content.sound = UNNotificationSound.defaultSound;
  if (notice[@"deepLink"]) content.userInfo = @{@"deepLink": notice[@"deepLink"]};
  UNNotificationTrigger *trigger = nil;
  NSNumber *at = notice[@"at"];
  if (at) {
    NSDate *date = [NSDate dateWithTimeIntervalSince1970:std::ceil(at.doubleValue / 1000.0)];
    NSCalendar *calendar = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
    calendar.timeZone = [NSTimeZone timeZoneWithName:notice[@"timezone"]] ?: [NSTimeZone timeZoneForSecondsFromGMT:0];
    NSCalendarUnit units = NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay |
      NSCalendarUnitHour | NSCalendarUnitMinute | NSCalendarUnitSecond | NSCalendarUnitTimeZone;
    NSDateComponents *parts = [calendar components:units fromDate:date];
    // A calendar trigger may resolve an ambiguous wall clock to a different instant.
    if ([[calendar dateFromComponents:parts] compare:date] != NSOrderedSame) {
      calendar.timeZone = [NSTimeZone timeZoneForSecondsFromGMT:0];
      parts = [calendar components:units fromDate:date];
    }
    trigger = [UNCalendarNotificationTrigger triggerWithDateMatchingComponents:parts repeats:NO];
  }
  [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:Identifier(notice[@"key"]) content:content trigger:trigger]
    withCompletionHandler:^(NSError *error) { reply(NSNull.null, error); }];
}

static void List(UNUserNotificationCenter *center, Reply reply) {
  [center getPendingNotificationRequestsWithCompletionHandler:^(NSArray<UNNotificationRequest *> *pending) {
    [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *delivered) {
      reply(@{@"pending": Keys([pending valueForKey:@"identifier"]),
              @"delivered": Keys([delivered valueForKeyPath:@"request.identifier"])}, nil);
    }];
  }];
}

static void LoginItem(NSNumber *enabled, Reply reply) {
  NSError *error = nil;
  SMAppService *service = SMAppService.mainAppService;
  SMAppServiceStatus status = service.status;
  // A first-run opt-out succeeds without trying to unregister an absent item.
  if (enabled.boolValue) {
    if (status != SMAppServiceStatusEnabled && status != SMAppServiceStatusRequiresApproval) [service registerAndReturnError:&error];
  } else if (status != SMAppServiceStatusNotRegistered && status != SMAppServiceStatusNotFound) {
    [service unregisterAndReturnError:&error];
  }
  reply(NSNull.null, error);
}

static void Invoke(NSString *operation, id input, Reply reply) {
  if ([operation isEqual:@"loginItem"]) { LoginItem(input, reply); return; }
  UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
  if ([operation isEqual:@"authorization"]) {
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
      switch (settings.authorizationStatus) {
        case UNAuthorizationStatusNotDetermined: reply(@"not-determined", nil); break;
        case UNAuthorizationStatusDenied: reply(@"denied", nil); break;
        default: reply(@"granted", nil); break;
      }
    }];
  } else if ([operation isEqual:@"authorize"]) {
    [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
      completionHandler:^(BOOL granted, NSError *error) { reply(@(granted), error); }];
  } else if ([operation isEqual:@"add"]) {
    Add(center, input, reply);
  } else if ([operation isEqual:@"list"]) {
    List(center, reply);
  } else if ([operation isEqual:@"cancel"]) {
    NSMutableArray *identifiers = [NSMutableArray array];
    for (NSString *key in input) [identifiers addObject:Identifier(key)];
    [center removePendingNotificationRequestsWithIdentifiers:identifiers];
    reply(NSNull.null, nil);
  } else {
    reply(nil, [NSError errorWithDomain:@"NOTIFY_MACOS_OPERATION_INVALID" code:1 userInfo:nil]);
  }
}

struct Work {
  napi_async_work handle;
  napi_deferred promise;
  std::string operation, input, output, error;
};

static std::string StringValue(napi_env env, napi_value value) {
  size_t size;
  napi_get_value_string_utf8(env, value, nullptr, 0, &size);
  std::string result(size + 1, '\0');
  napi_get_value_string_utf8(env, value, result.data(), result.size(), &size);
  result.resize(size);
  return result;
}

static void Execute(napi_env env, void *data) {
  @autoreleasepool {
    auto work = static_cast<Work *>(data);
    dispatch_semaphore_t finished = dispatch_semaphore_create(0);
    NSError *error = nil;
    NSData *json = [NSData dataWithBytes:work->input.data() length:work->input.size()];
    id input = [NSJSONSerialization JSONObjectWithData:json options:NSJSONReadingFragmentsAllowed error:&error];
    if (error) { work->error = error.localizedDescription.UTF8String; return; }
    @try {
      Invoke([NSString stringWithUTF8String:work->operation.c_str()], input, ^(id value, NSError *failure) {
        NSError *encodingError = nil;
        NSData *output = failure ? nil : [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingFragmentsAllowed error:&encodingError];
        if (output) work->output.assign(static_cast<const char *>(output.bytes), output.length);
        else work->error = (failure ?: encodingError).localizedDescription.UTF8String;
        dispatch_semaphore_signal(finished);
      });
      dispatch_semaphore_wait(finished, DISPATCH_TIME_FOREVER);
    } @catch (NSException *exception) {
      work->error = exception.reason.UTF8String;
    }
  }
}

static void Complete(napi_env env, napi_status status, void *data) {
  auto work = static_cast<Work *>(data);
  napi_value message;
  if (status != napi_ok || !work->error.empty()) {
    auto detail = "NOTIFY_MACOS_FAILED: " + work->error;
    napi_create_string_utf8(env, detail.c_str(), NAPI_AUTO_LENGTH, &message);
    napi_value error;
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, work->promise, error);
  } else {
    napi_create_string_utf8(env, work->output.c_str(), work->output.size(), &message);
    napi_resolve_deferred(env, work->promise, message);
  }
  napi_delete_async_work(env, work->handle);
  delete work;
}

static napi_value Request(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], promise, name;
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  napi_valuetype op, payload;
  if (argc != 2 || napi_typeof(env, args[0], &op) != napi_ok || napi_typeof(env, args[1], &payload) != napi_ok ||
      op != napi_string || payload != napi_string) {
    napi_throw_type_error(env, "NOTIFY_MACOS_INPUT_INVALID", "Expected operation and JSON strings");
    return nullptr;
  }
  auto work = new Work{};
  work->operation = StringValue(env, args[0]);
  work->input = StringValue(env, args[1]);
  napi_create_promise(env, &work->promise, &promise);
  napi_create_string_utf8(env, "SchedulerNotification", NAPI_AUTO_LENGTH, &name);
  napi_create_async_work(env, nullptr, name, Execute, Complete, work, &work->handle);
  napi_queue_async_work(env, work->handle);
  return promise;
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_value request;
  napi_create_function(env, "request", NAPI_AUTO_LENGTH, Request, nullptr, &request);
  napi_set_named_property(env, exports, "request", request);
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
