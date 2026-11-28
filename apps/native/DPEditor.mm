#import <TargetConditionals.h>
#import <React/RCTView.h>
#import <React/RCTViewManager.h>
#import <WebKit/WebKit.h>
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>
#else
#import <UIKit/UIKit.h>
#endif

@class DPEditorView;
@interface DPMessageProxy : NSObject <WKScriptMessageHandler>
@property (nonatomic, weak) DPEditorView *owner;
@end

@interface DPEditorView : RCTView <WKNavigationDelegate>
@property (nonatomic, copy) NSString *html;
@property (nonatomic, assign) BOOL dark;
@property (nonatomic, assign) BOOL embedded;
@property (nonatomic, copy) RCTDirectEventBlock onDocumentChange;
@property (nonatomic, copy) RCTDirectEventBlock onHeightChange;
@property (nonatomic, copy) RCTDirectEventBlock onScrollAttempt;
@property (nonatomic, copy) RCTDirectEventBlock onReady;
@property (nonatomic, strong) WKWebView *webView;
- (void)receiveMessage:(WKScriptMessage *)message;
@end

@implementation DPMessageProxy
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
{
  [self.owner receiveMessage:message];
}
@end

@implementation DPEditorView
- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
    configuration.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    DPMessageProxy *proxy = [DPMessageProxy new];
    proxy.owner = self;
    [configuration.userContentController addScriptMessageHandler:proxy name:@"doompile"];
    NSString *bridge = @"window.ReactNativeWebView={postMessage:function(value){window.webkit.messageHandlers.doompile.postMessage(value)}};";
    [configuration.userContentController addUserScript:[[WKUserScript alloc] initWithSource:bridge injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    _webView = [[WKWebView alloc] initWithFrame:self.bounds configuration:configuration];
    _webView.navigationDelegate = self;
#if TARGET_OS_OSX
    _webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [_webView setValue:@NO forKey:@"drawsBackground"];
#else
    _webView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _webView.opaque = NO;
    _webView.backgroundColor = UIColor.clearColor;
    _webView.scrollView.keyboardDismissMode = UIScrollViewKeyboardDismissModeInteractive;
    _webView.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
#endif
    [self addSubview:_webView];
  }
  return self;
}
- (void)setHtml:(NSString *)html
{
  if ([_html isEqualToString:html]) return;
  _html = [html copy];
  [_webView loadHTMLString:_html ?: @"" baseURL:nil];
}
- (void)setEmbedded:(BOOL)embedded
{
  _embedded = embedded;
#if !TARGET_OS_OSX
  _webView.scrollView.scrollEnabled = !embedded;
  _webView.scrollView.bounces = !embedded;
#endif
}
- (void)receiveMessage:(WKScriptMessage *)message
{
  if (!message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSString.class]) return;
  NSData *data = [message.body dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *payload = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![payload isKindOfClass:NSDictionary.class]) return;
  if ([payload[@"type"] isEqual:@"ready"]) {
    if (self.onReady) self.onReady(@{});
    return;
  }
  if ([payload[@"type"] isEqual:@"height"] && [payload[@"height"] isKindOfClass:NSNumber.class]) {
    if (self.onHeightChange) self.onHeightChange(@{@"height": payload[@"height"]});
    return;
  }
  if (self.embedded && [payload[@"type"] isEqual:@"scrollAttempt"] && [payload[@"deltaY"] isKindOfClass:NSNumber.class]) {
    double deltaY = [payload[@"deltaY"] doubleValue];
    if (deltaY > -100000 && deltaY < 100000 && self.onScrollAttempt) self.onScrollAttempt(@{@"deltaY": @(deltaY)});
    return;
  }
  id content = payload[@"content"];
  if ([content isKindOfClass:NSDictionary.class]) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:content options:0 error:nil];
    content = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
  }
  if ([content isKindOfClass:NSString.class] && self.onDocumentChange) {
    self.onDocumentChange(@{@"content": content, @"text": [payload[@"text"] isKindOfClass:NSString.class] ? payload[@"text"] : @""});
  }
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler
{
  NSURL *url = action.request.URL;
  if (action.navigationType == WKNavigationTypeLinkActivated && url) {
    if ([@[@"https", @"http", @"mailto"] containsObject:url.scheme.lowercaseString]) {
#if TARGET_OS_OSX
      [NSWorkspace.sharedWorkspace openURL:url];
#else
      [UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil];
#endif
    }
    decisionHandler(WKNavigationActionPolicyCancel);
    return;
  }
  decisionHandler((!url || [@[@"about", @"file", @"data"] containsObject:url.scheme.lowercaseString]) ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
@end

@interface DPEditorManager : RCTViewManager
@end
@implementation DPEditorManager
RCT_EXPORT_MODULE(DPEditor)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (RCTView *)view { return [DPEditorView new]; }
RCT_EXPORT_VIEW_PROPERTY(html, NSString)
RCT_EXPORT_VIEW_PROPERTY(dark, BOOL)
RCT_EXPORT_VIEW_PROPERTY(embedded, BOOL)
RCT_EXPORT_VIEW_PROPERTY(onDocumentChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onHeightChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onScrollAttempt, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onReady, RCTDirectEventBlock)
RCT_EXPORT_METHOD(selectionHaptic)
{
  dispatch_async(dispatch_get_main_queue(), ^{
#if TARGET_OS_OSX
    [NSHapticFeedbackManager.defaultPerformer performFeedbackPattern:NSHapticFeedbackPatternAlignment performanceTime:NSHapticFeedbackPerformanceTimeNow];
#else
    UISelectionFeedbackGenerator *feedback = [UISelectionFeedbackGenerator new];
    [feedback selectionChanged];
#endif
  });
}
@end
