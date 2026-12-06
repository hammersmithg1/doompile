#import <React/RCTBridgeModule.h>
#import <Foundation/Foundation.h>
#import <objc/message.h>

static NSString *const DPSearchGroup = @"group.app.doompile";
static NSString *const DPSearchProviderKey = @"agenticSearch.provider";
static NSString *const DPSearchUpdatedAtKey = @"agenticSearch.updatedAt";
static NSString *const DPSearchExtension = @"app.doompile.safari";

static NSString *DPSearchSettingsIdentifier(void)
{
  NSString *identifier = [NSBundle.mainBundle objectForInfoDictionaryKey:@"DoompileSafariExtensionIdentifier"];
  if (![identifier isKindOfClass:NSString.class] || [identifier containsString:@"$("] || [identifier hasSuffix:@" ()"]) return nil;
  return identifier.length ? identifier : nil;
}

static BOOL DPIsSearchProvider(NSString *value)
{
  return value && [@[@"system", @"chatgpt", @"claude", @"perplexity", @"google", @"yandex", @"alice", @"giga"] containsObject:value];
}

// Invoke public SafariServices APIs dynamically so the iOS 17 deployment target
// and build SDKs predating iOS 26.2 can still compile and run this host.
static BOOL DPSearchSettingsSupported(void)
{
  return DPSearchSettingsIdentifier() && [NSClassFromString(@"SFSafariSettings") respondsToSelector:NSSelectorFromString(@"openExtensionsSettingsForIdentifiers:completionHandler:")];
}

@interface DPAgenticSearch : NSObject <RCTBridgeModule>
@end

@implementation DPAgenticSearch
RCT_EXPORT_MODULE(DPAgenticSearch)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }

- (NSMutableDictionary *)settings
{
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:DPSearchGroup];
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
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:DPSearchGroup];
  [defaults setObject:provider forKey:DPSearchProviderKey];
  [defaults setDouble:NSDate.date.timeIntervalSince1970 * 1000 forKey:DPSearchUpdatedAtKey];
  // The Safari extension runs in another process and may read immediately.
  [defaults synchronize];
  [self resolveSettings:resolve];
}

RCT_EXPORT_METHOD(openSettings:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if (!DPSearchSettingsSupported()) {
    reject(@"SAFARI_SETTINGS_UNAVAILABLE", @"Откройте Настройки → Приложения → Safari → Расширения.", nil);
    return;
  }
  Class settingsClass = NSClassFromString(@"SFSafariSettings");
  SEL selector = NSSelectorFromString(@"openExtensionsSettingsForIdentifiers:completionHandler:");
  void (^completion)(NSError *) = ^(NSError *error) {
    if (error) reject(@"SAFARI_SETTINGS_FAILED", @"Не удалось открыть настройки Safari.", error);
    else resolve(nil);
  };
  // Settings accepts the composed "bundle identifier (team identifier)";
  // getStateOfExtension above separately accepts the plain bundle identifier.
  ((void (*)(id, SEL, NSArray *, id))objc_msgSend)(settingsClass, selector, @[DPSearchSettingsIdentifier()], completion);
}
@end
