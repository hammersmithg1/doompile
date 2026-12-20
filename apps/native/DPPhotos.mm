#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(DPPhotos, NSObject)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
#if TARGET_OS_OSX
RCT_EXTERN_METHOD(pastedImage:(NSString *)dataURL resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
#else
RCT_EXTERN_METHOD(cancelPick)
#endif
RCT_EXTERN_METHOD(pick:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
