#import <React/RCTBridgeModule.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <TargetConditionals.h>

/// Atomic local documents. This namespace is independent of the retired app's database.
@interface NotesStorage : NSObject <RCTBridgeModule>
@end
@implementation NotesStorage
RCT_EXPORT_MODULE(NotesStorage)
+ (BOOL)requiresMainQueueSetup { return NO; }
- (dispatch_queue_t)methodQueue
{
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{ queue = dispatch_queue_create("app.doompile.notes-storage", DISPATCH_QUEUE_SERIAL); });
  return queue;
}
- (NSURL *)urlForKey:(NSString *)key error:(NSError **)error
{
  if (!key.length || key.length > 1024) {
    if (error) *error = [NSError errorWithDomain:@"DoompileStorage" code:1 userInfo:@{NSLocalizedDescriptionKey:@"Недопустимый ключ хранилища."}];
    return nil;
  }
  NSFileManager *files = NSFileManager.defaultManager;
  NSURL *support = [files URLForDirectory:NSApplicationSupportDirectory inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:error];
  if (!support) return nil;
  NSURL *directory = [support URLByAppendingPathComponent:@"Doompile/Notes" isDirectory:YES];
  if (![files createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:error]) return nil;
  NSString *filename = [[[key dataUsingEncoding:NSUTF8StringEncoding] base64EncodedStringWithOptions:0] stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
  return [directory URLByAppendingPathComponent:[filename stringByAppendingString:@".json"]];
}
RCT_EXPORT_METHOD(getItem:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if ([key hasPrefix:@"session:"]) {
    NSDictionary *query = @{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @"app.doompile.mvp",
      (__bridge id)kSecAttrAccount: key,
      (__bridge id)kSecReturnData: @YES,
      (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
    };
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status == errSecItemNotFound) { resolve([NSNull null]); return; }
    if (status != errSecSuccess) { reject(@"KEYCHAIN_READ_FAILED", @"Не удалось прочитать сеанс входа.", nil); return; }
    NSData *data = CFBridgingRelease(result);
    resolve([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
    return;
  }
  NSError *error;
  NSURL *url = [self urlForKey:key error:&error];
  if (!url) { reject(@"READ_FAILED", @"Не удалось открыть хранилище заметок.", error); return; }
  NSData *data = [NSData dataWithContentsOfURL:url options:0 error:&error];
  if (!data && error.code == NSFileReadNoSuchFileError) { resolve([NSNull null]); return; }
  NSString *value = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
  if (!value) { reject(@"READ_FAILED", @"Не удалось прочитать заметки.", error); return; }
  resolve(value);
}
RCT_EXPORT_METHOD(setItem:(NSString *)key value:(NSString *)value resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  if ([key hasPrefix:@"session:"]) {
    NSDictionary *query = @{
      (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService: @"app.doompile.mvp",
      (__bridge id)kSecAttrAccount: key,
    };
    if (!value.length) {
      OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
      if (status == errSecSuccess || status == errSecItemNotFound) resolve(nil);
      else reject(@"KEYCHAIN_WRITE_FAILED", @"Не удалось завершить сеанс входа.", nil);
      return;
    }
    NSDictionary *attributes = @{(__bridge id)kSecValueData:[value dataUsingEncoding:NSUTF8StringEncoding]};
    OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)attributes);
    if (status == errSecItemNotFound) {
      NSMutableDictionary *insert = [query mutableCopy];
      [insert addEntriesFromDictionary:attributes];
#if !TARGET_OS_OSX
      insert[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
#endif
      status = SecItemAdd((__bridge CFDictionaryRef)insert, NULL);
    }
    if (status != errSecSuccess) { reject(@"KEYCHAIN_WRITE_FAILED", @"Не удалось сохранить сеанс входа.", nil); return; }
    resolve(nil);
    return;
  }
  NSError *error;
  NSURL *url = [self urlForKey:key error:&error];
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  if (!url || !data || ![data writeToURL:url options:NSDataWritingAtomic error:&error]) {
    reject(@"WRITE_FAILED", @"Не удалось сохранить заметки на устройстве.", error);
    return;
  }
#if !TARGET_OS_OSX
  [NSFileManager.defaultManager setAttributes:@{NSFileProtectionKey:NSFileProtectionCompleteUntilFirstUserAuthentication} ofItemAtPath:url.path error:nil];
#endif
  resolve(nil);
}
@end
