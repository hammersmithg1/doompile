#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(DPSharedInbox, NSObject)
+ (BOOL)requiresMainQueueSetup { return NO; }
RCT_EXTERN_METHOD(bind:(NSString *)account resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(next:(NSString *)account resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(acknowledge:(NSString *)account id:(NSString *)identifier resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
