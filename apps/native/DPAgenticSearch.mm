#import <React/RCTBridgeModule.h>
#import <Foundation/Foundation.h>
#import <TargetConditionals.h>
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>
#import <SafariServices/SafariServices.h>
#else
#import <UIKit/UIKit.h>
#endif
#import <objc/message.h>

static NSString *DPSearchGroup(void)
{
#if TARGET_OS_OSX
  return [NSBundle.mainBundle objectForInfoDictionaryKey:@"DoompileAppGroup"] ?: @"group.app.doompile";
#else
  return @"group.app.doompile";
#endif
}
static NSString *const DPSearchProviderKey = @"agenticSearch.provider";
static NSString *const DPSearchUpdatedAtKey = @"agenticSearch.updatedAt";
static NSString *const DPSearchExtension =
#if TARGET_OS_OSX
  @"app.doompile.macos.safari";
#else
  @"app.doompile.safari";
#endif

static BOOL DPIsSearchProvider(NSString *value)
{
  return value && [@[@"system", @"chatgpt", @"claude", @"perplexity", @"google", @"yandex", @"alice", @"giga"] containsObject:value];
}

// Invoke public SafariServices APIs dynamically so the iOS 17 deployment target
// and build SDKs predating iOS 26.2 can still compile and run this host.
static BOOL DPSearchSettingsSupported(void)
{
#if TARGET_OS_OSX
  return [SFSafariApplication respondsToSelector:@selector(showPreferencesForExtensionWithIdentifier:completionHandler:)];
#else
  return [NSClassFromString(@"SFSafariSettings") respondsToSelector:NSSelectorFromString(@"openExtensionsSettingsForIdentifiers:completionHandler:")];
#endif
}

@interface DPAgenticSearch : NSObject <RCTBridgeModule>
#if !TARGET_OS_OSX
@property (nonatomic, strong) NSMutableArray<NSNumber *> *settingsOpenTimes;
- (void)openSafariSettingsForIdentifiers:(NSArray<NSString *> *)identifiers
                           detailError:(NSError *)detailError
                              resolver:(RCTPromiseResolveBlock)resolve
                              rejecter:(RCTPromiseRejectBlock)reject;
#endif
@end

@implementation DPAgenticSearch
RCT_EXPORT_MODULE(DPAgenticSearch)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (NSMutableDictionary *)settings
{
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:DPSearchGroup()];
  NSString *provider = [defaults stringForKey:DPSearchProviderKey];
  return [@{
    @"provider": DPIsSearchProvider(provider) ? provider : @"system",
    @"updatedAt": @([defaults doubleForKey:DPSearchUpdatedAtKey]),
    @"extensionEnabled": NSNull.null,
    @"settingsLinkSupported": @(DPSearchSettingsSupported()),
  } mutableCopy];
}

- (void)resolveSettings:(RCTPromiseResolveBlock)resolve
{
  NSMutableDictionary *settings = [self settings];
  Class manager = NSClassFromString(@"SFSafariExtensionManager");
  SEL selector = NSSelectorFromString(@"getStateOfExtensionWithIdentifier:completionHandler:");
  if (![manager respondsToSelector:selector]) { resolve(settings); return; }
  __block BOOL completed = NO;
  void (^completion)(id, NSError *) = ^(id state, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (completed) return;
      completed = YES;
      SEL enabledSelector = NSSelectorFromString(@"isEnabled");
      if (!error && [state respondsToSelector:enabledSelector]) {
        BOOL enabled = ((BOOL (*)(id, SEL))objc_msgSend)(state, enabledSelector);
        settings[@"extensionEnabled"] = @(enabled);
      }
      resolve(settings);
    });
  };
  // Provider changes remain usable if Safari's state service never replies.
  // An unavailable state stays unknown, rather than reporting the extension off.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    completion(nil, nil);
  });
  ((void (*)(id, SEL, NSString *, id))objc_msgSend)(manager, selector, DPSearchExtension, completion);
}

RCT_EXPORT_METHOD(getSettings:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  [self resolveSettings:resolve];
}

RCT_EXPORT_METHOD(setProvider:(NSString *)provider resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if (!DPIsSearchProvider(provider)) {
    reject(@"INVALID_SEARCH_PROVIDER", @"Неизвестная поисковая система.", nil);
    return;
  }
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:DPSearchGroup()];
  [defaults setObject:provider forKey:DPSearchProviderKey];
  [defaults setDouble:NSDate.date.timeIntervalSince1970 * 1000 forKey:DPSearchUpdatedAtKey];
  // The Safari extension runs in another process and may read immediately.
  [defaults synchronize];
  [self resolveSettings:resolve];
}

RCT_EXPORT_METHOD(openSettings:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
#if TARGET_OS_OSX
  [SFSafariApplication showPreferencesForExtensionWithIdentifier:DPSearchExtension completionHandler:^(NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (error) reject(@"SAFARI_SETTINGS_FAILED", @"Откройте Safari → Настройки → Расширения → Agentic Search.", error);
      else resolve(nil);
    });
  }];
#else
  if (!DPSearchSettingsSupported()) {
    reject(@"SAFARI_SETTINGS_UNAVAILABLE", @"Откройте Настройки → Приложения → Safari → Расширения.", nil);
    return;
  }
  if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) {
    reject(@"SAFARI_SETTINGS_NOT_ACTIVE", @"Вернитесь в Doompile и попробуйте открыть настройки Safari ещё раз.", nil);
    return;
  }
  [self openSafariSettingsForIdentifiers:@[DPSearchExtension] detailError:nil resolver:resolve rejecter:reject];
#endif
}

#if !TARGET_OS_OSX
- (void)openSafariSettingsForIdentifiers:(NSArray<NSString *> *)identifiers
                           detailError:(NSError *)detailError
                              resolver:(RCTPromiseResolveBlock)resolve
                              rejecter:(RCTPromiseRejectBlock)reject
{
  // Safari rate-limits this public API. Count the detail and fallback calls in
  // the same rolling window; never issue more than two calls in 60 seconds.
  NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
  if (!self.settingsOpenTimes) self.settingsOpenTimes = [NSMutableArray array];
  while (self.settingsOpenTimes.count && now - self.settingsOpenTimes.firstObject.doubleValue >= 60)
    [self.settingsOpenTimes removeObjectAtIndex:0];
  if (self.settingsOpenTimes.count >= 2) {
    reject(@"SAFARI_SETTINGS_THROTTLED", @"Повторите через минуту или откройте Настройки → Приложения → Safari → Расширения → Agentic Search.", nil);
    return;
  }
  [self.settingsOpenTimes addObject:@(now)];
  Class settingsClass = NSClassFromString(@"SFSafariSettings");
  SEL selector = NSSelectorFromString(@"openExtensionsSettingsForIdentifiers:completionHandler:");
  void (^completion)(NSError *) = ^(NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (!error) { resolve(nil); return; }
      if (identifiers.count && UIApplication.sharedApplication.applicationState == UIApplicationStateActive) {
        // If Settings cannot locate this extension, still open the public
        // Extensions pane so the permission flow can continue there.
        [self openSafariSettingsForIdentifiers:@[] detailError:error resolver:resolve rejecter:reject];
        return;
      }
      // Keep native diagnostics in the rejected promise without exposing
      // technical codes in the settings UI.
      NSMutableDictionary *details = [error.userInfo mutableCopy] ?: [NSMutableDictionary dictionary];
      details[@"safariSettingsErrorCode"] = @(error.code);
      if (detailError) details[@"safariSettingsDetailError"] = @{
        @"domain": detailError.domain, @"code": @(detailError.code),
      };
      NSError *diagnostic = [NSError errorWithDomain:error.domain code:error.code userInfo:details];
      reject(@"SAFARI_SETTINGS_FAILED", @"Повторите через минуту или откройте Настройки → Приложения → Safari → Расширения → Agentic Search.", diagnostic);
    });
  };
  // This API takes extension identifiers. The team-suffixed composed identifier
  // belongs to Safari's export/management formats, not the bundle identifier.
  ((void (*)(id, SEL, NSArray *, id))objc_msgSend)(settingsClass, selector, identifiers, completion);
}
#endif
@end
