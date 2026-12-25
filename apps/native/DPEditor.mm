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
@property (nonatomic, assign) BOOL active;
@property (nonatomic, copy) NSString *visibleViewport;
@property (nonatomic, copy) NSString *mediaState;
@property (nonatomic, copy) NSString *documentPatch;
@property (nonatomic, copy) RCTDirectEventBlock onMediaAction;
@property (nonatomic, copy) RCTDirectEventBlock onDocumentChange;
@property (nonatomic, copy) RCTDirectEventBlock onHeightChange;
@property (nonatomic, copy) RCTDirectEventBlock onScrollAttempt;
@property (nonatomic, copy) RCTDirectEventBlock onCaretChange;
@property (nonatomic, copy) RCTDirectEventBlock onDraftCollapse;
@property (nonatomic, copy) RCTDirectEventBlock onReady;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) WKNavigation *currentNavigation;
@property (nonatomic, assign) NSUInteger loadGeneration;
@property (nonatomic, assign) NSUInteger watchdogGeneration;
@property (nonatomic, assign) BOOL bridgeReady;
@property (nonatomic, assign) BOOL documentChanged;
@property (nonatomic, assign) BOOL recoveryAttempted;
- (void)createWebViewWithIsolatedStore:(BOOL)isolated;
- (void)removeWebView;
- (void)loadCurrentHTML;
- (void)invalidateReadyWatchdog;
- (void)armReadyWatchdog;
- (void)markBridgeReady;
- (void)applyVisibleViewport;
- (void)applyMediaState;
- (NSString *)mediaStateJSON;
- (NSString *)documentPatchJSON;
- (void)applyDocumentPatch;
- (void)applyActivity;
- (void)recoverBeforeEditingForEvent:(NSString *)event;
- (void)handleNavigationFailure:(WKNavigation *)navigation webView:(WKWebView *)webView error:(NSError *)error;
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
    _active = YES;
    [self createWebViewWithIsolatedStore:NO];
  }
  return self;
}
- (void)createWebViewWithIsolatedStore:(BOOL)isolated
{
  // Normal editor mounts share a session. A single recovery gets a separate
  // ephemeral session so it cannot reuse the WebContent process that hung.
  static WKWebsiteDataStore *sharedStore;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    sharedStore = WKWebsiteDataStore.nonPersistentDataStore;
  });
  WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
  configuration.websiteDataStore = isolated ? WKWebsiteDataStore.nonPersistentDataStore : sharedStore;
  DPMessageProxy *proxy = [DPMessageProxy new];
  proxy.owner = self;
  [configuration.userContentController addScriptMessageHandler:proxy name:@"doompile"];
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
  [self setEmbedded:_embedded];
  [self addSubview:_webView];
  [self applyActivity];
}
- (void)removeWebView
{
  WKWebView *previous = _webView;
  _webView = nil;
  _currentNavigation = nil;
  previous.navigationDelegate = nil;
  [previous.configuration.userContentController removeScriptMessageHandlerForName:@"doompile"];
  [previous stopLoading];
  [previous removeFromSuperview];
}
- (void)dealloc
{
  [self invalidateReadyWatchdog];
  [self removeWebView];
}
- (void)setHtml:(NSString *)html
{
  if ([_html isEqualToString:html]) return;
  _html = [html copy];
  _loadGeneration += 1;
  _bridgeReady = NO;
  _documentChanged = NO;
  _recoveryAttempted = NO;
  [self invalidateReadyWatchdog];
  _currentNavigation = nil;
  [_webView stopLoading];
  [self loadCurrentHTML];
}
- (void)loadCurrentHTML
{
  // Tag messages at document start: late messages from a previous HTML load
  // must not make a replacement document look ready or edited.
  NSString *bridge = [NSString stringWithFormat:@"window.__DOOMPILE_ACTIVE__=%@;window.ReactNativeWebView={postMessage:function(value){window.webkit.messageHandlers.doompile.postMessage({generation:%lu,payload:value})}};", _active ? @"true" : @"false", (unsigned long)_loadGeneration];
  WKUserContentController *controller = _webView.configuration.userContentController;
  [controller removeAllUserScripts];
  [controller addUserScript:[[WKUserScript alloc] initWithSource:bridge injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
  NSString *initialMedia = [NSString stringWithFormat:@"window.__DOOMPILE_MEDIA_STATE__=%@;", [self mediaStateJSON]];
  [controller addUserScript:[[WKUserScript alloc] initWithSource:initialMedia injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
  NSString *initialPatch = [NSString stringWithFormat:@"window.__DOOMPILE_DOCUMENT_PATCH__=%@;", [self documentPatchJSON]];
  [controller addUserScript:[[WKUserScript alloc] initWithSource:initialPatch injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
  _currentNavigation = [_webView loadHTMLString:_html ?: @"" baseURL:nil];
  [self armReadyWatchdog];
}
- (void)invalidateReadyWatchdog
{
  _watchdogGeneration += 1;
}
- (void)armReadyWatchdog
{
  [self invalidateReadyWatchdog];
  if (!self.window || !_html || _bridgeReady || _documentChanged || _recoveryAttempted) return;
  NSUInteger watchdog = _watchdogGeneration;
  NSUInteger generation = _loadGeneration;
  __weak DPEditorView *weakSelf = self;
  __weak WKWebView *weakWebView = _webView;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
    DPEditorView *view = weakSelf;
    if (!view || view.watchdogGeneration != watchdog || view.loadGeneration != generation || view.webView != weakWebView || view.bridgeReady) return;
    [view recoverBeforeEditingForEvent:@"ready-timeout"];
  });
}
- (void)markBridgeReady
{
  BOOL wasReady = _bridgeReady;
  _bridgeReady = YES;
  [self invalidateReadyWatchdog];
  if (!wasReady) {
    NSLog(@"[DPEditor] bridge-ready");
    [self applyActivity];
    [self applyVisibleViewport];
    [self applyMediaState];
    [self applyDocumentPatch];
    if (self.onReady) self.onReady(@{});
  }
}
- (void)setActive:(BOOL)active
{
  if (_active == active) return;
  _active = active;
  [self applyActivity];
}
- (void)applyActivity
{
  if (!_webView) return;
#if TARGET_OS_OSX
  [_webView setAccessibilityHidden:!_active];
  NSResponder *responder = self.window.firstResponder;
  if (!_active && [responder isKindOfClass:NSView.class] &&
      (responder == _webView || [(NSView *)responder isDescendantOf:_webView])) {
    [self.window makeFirstResponder:nil];
  }
#else
  _webView.accessibilityElementsHidden = !_active;
  _webView.userInteractionEnabled = _active;
  if (!_active) [_webView endEditing:YES];
#endif
  if (!_bridgeReady) return;
  NSString *script = [NSString stringWithFormat:@"window.__DOOMPILE_ACTIVE__=%@;window.dispatchEvent(new Event('doompile-active'));", _active ? @"true" : @"false"];
  [_webView evaluateJavaScript:script completionHandler:nil];
}
- (void)setVisibleViewport:(NSString *)visibleViewport
{
  if ([_visibleViewport isEqualToString:visibleViewport]) return;
  _visibleViewport = [visibleViewport copy];
  if (_bridgeReady) [self applyVisibleViewport];
}
- (void)applyVisibleViewport
{
  if (!_embedded || !_webView || !_visibleViewport) return;
  // The host sends geometry separately so keyboard changes never reload HTML.
  NSData *data = [_visibleViewport dataUsingEncoding:NSUTF8StringEncoding];
  id viewport = [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingFragmentsAllowed error:nil];
  if (viewport != NSNull.null) {
    if (![viewport isKindOfClass:NSDictionary.class] ||
        ![viewport[@"top"] isKindOfClass:NSNumber.class] ||
        ![viewport[@"height"] isKindOfClass:NSNumber.class]) return;
    double top = [viewport[@"top"] doubleValue], height = [viewport[@"height"] doubleValue];
    if (!(top >= 0 && top < 100000 && height > 0 && height < 100000)) return;
  }
  NSString *script = [NSString stringWithFormat:@"window.__DOOMPILE_VISIBLE_VIEWPORT__=%@;window.dispatchEvent(new Event('doompile-viewport'));", _visibleViewport];
  [_webView evaluateJavaScript:script completionHandler:nil];
}
- (void)recoverBeforeEditingForEvent:(NSString *)event
{
  if (!_html || _documentChanged || _recoveryAttempted) return;
  _bridgeReady = NO;
  [self invalidateReadyWatchdog];
  // A detached view must not create another process. If reattached, its
  // readiness watchdog can recover the failed load then.
  if (!self.window) return;
  _recoveryAttempted = YES;
  NSLog(@"[DPEditor] recovery %@", event);
  [self removeWebView];
  [self createWebViewWithIsolatedStore:YES];
  [self loadCurrentHTML];
}
#if TARGET_OS_OSX
- (void)viewDidMoveToWindow
{
  [super viewDidMoveToWindow];
  [self armReadyWatchdog];
}
#else
- (void)didMoveToWindow
{
  [super didMoveToWindow];
  [self armReadyWatchdog];
}
#endif
- (NSString *)mediaStateJSON
{
  NSData *data = [_mediaState ?: @"{}" dataUsingEncoding:NSUTF8StringEncoding];
  id state = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![state isKindOfClass:NSDictionary.class]) return @"{}";
  NSData *serialized = [NSJSONSerialization dataWithJSONObject:state options:0 error:nil];
  return [[NSString alloc] initWithData:serialized encoding:NSUTF8StringEncoding] ?: @"{}";
}
- (void)setMediaState:(NSString *)mediaState
{
  if ([_mediaState isEqualToString:mediaState]) return;
  _mediaState = [mediaState copy];
  [self applyMediaState];
}
- (void)applyMediaState
{
  if (!_webView || !_bridgeReady) return;
  NSString *script = [NSString stringWithFormat:@"window.__DOOMPILE_MEDIA_STATE__=%@;window.dispatchEvent(new CustomEvent('doompile-media-state',{detail:window.__DOOMPILE_MEDIA_STATE__}));", [self mediaStateJSON]];
  [_webView evaluateJavaScript:script completionHandler:nil];
}
- (NSString *)documentPatchJSON
{
  NSData *data = [_documentPatch ?: @"{}" dataUsingEncoding:NSUTF8StringEncoding];
  id patch = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![patch isKindOfClass:NSDictionary.class]) return @"{}";
  NSData *serialized = [NSJSONSerialization dataWithJSONObject:patch options:0 error:nil];
  return [[NSString alloc] initWithData:serialized encoding:NSUTF8StringEncoding] ?: @"{}";
}
- (void)setDocumentPatch:(NSString *)documentPatch
{
  if ([_documentPatch isEqualToString:documentPatch]) return;
  _documentPatch = [documentPatch copy];
  [self applyDocumentPatch];
}
- (void)applyDocumentPatch
{
  if (!_webView || !_bridgeReady) return;
  NSString *script = [NSString stringWithFormat:@"window.__DOOMPILE_DOCUMENT_PATCH__=%@;window.dispatchEvent(new CustomEvent('doompile-document-patch',{detail:window.__DOOMPILE_DOCUMENT_PATCH__}));", [self documentPatchJSON]];
  [_webView evaluateJavaScript:script completionHandler:nil];
}
- (void)setEmbedded:(BOOL)embedded
{
  _embedded = embedded;
#if !TARGET_OS_OSX
  // The host follows keyboard bounds. Only .editor-scroll inside the
  // document may move, otherwise UIKit drags the toolbar along with it.
  _webView.scrollView.scrollEnabled = NO;
  _webView.scrollView.bounces = NO;
  _webView.scrollView.alwaysBounceVertical = NO;
#endif
}
- (void)receiveMessage:(WKScriptMessage *)message
{
  if (message.webView != _webView || !message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSDictionary.class]) return;
  NSDictionary *envelope = message.body;
  if (![envelope[@"generation"] isKindOfClass:NSNumber.class] || [envelope[@"generation"] unsignedIntegerValue] != _loadGeneration || ![envelope[@"payload"] isKindOfClass:NSString.class]) return;
  NSData *data = [envelope[@"payload"] dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *payload = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![payload isKindOfClass:NSDictionary.class]) return;
  if ([@[@"meeting-record", @"audio-playback", @"note-open", @"note-action"] containsObject:payload[@"type"]]) {
    if (_active && self.onMediaAction) self.onMediaAction(@{@"message": envelope[@"payload"]});
    return;
  }
  if ([payload[@"type"] isEqual:@"ready"]) {
    [self markBridgeReady];
    return;
  }
  if ([payload[@"type"] isEqual:@"collapse-draft"]) {
    if (_active && self.onDraftCollapse && [payload[@"documentToken"] isKindOfClass:NSString.class])
      self.onDraftCollapse(@{@"documentToken": payload[@"documentToken"]});
    return;
  }
  if ([payload[@"type"] isEqual:@"height"] && [payload[@"height"] isKindOfClass:NSNumber.class]) {
    if (self.onHeightChange) self.onHeightChange(@{@"height": payload[@"height"]});
    return;
  }
  if (self.embedded && [payload[@"type"] isEqual:@"caret"] && self.onCaretChange) {
    if (![payload[@"focused"] isKindOfClass:NSNumber.class] ||
        ![payload[@"top"] isKindOfClass:NSNumber.class] ||
        ![payload[@"bottom"] isKindOfClass:NSNumber.class]) return;
    double top = [payload[@"top"] doubleValue], bottom = [payload[@"bottom"] doubleValue];
    if (!(top > -100000 && bottom >= top && bottom < 100000)) return;
    NSMutableDictionary *geometry = [@{@"focused": payload[@"focused"], @"top": @(top), @"bottom": @(bottom), @"reveal": @([payload[@"reveal"] boolValue])} mutableCopy];
    if ([payload[@"menuTop"] isKindOfClass:NSNumber.class] && [payload[@"menuBottom"] isKindOfClass:NSNumber.class]) {
      double menuTop = [payload[@"menuTop"] doubleValue], menuBottom = [payload[@"menuBottom"] doubleValue];
      if (menuTop > -100000 && menuBottom >= menuTop && menuBottom < 100000) {
        geometry[@"menuTop"] = @(menuTop); geometry[@"menuBottom"] = @(menuBottom);
      }
    }
    self.onCaretChange(geometry);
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
  if ([content isKindOfClass:NSString.class]) {
    _documentChanged = YES;
    [self markBridgeReady];
    if (self.onDocumentChange) {
      NSMutableDictionary *event = [@{@"content": content, @"text": [payload[@"text"] isKindOfClass:NSString.class] ? payload[@"text"] : @""} mutableCopy];
      if ([payload[@"documentToken"] isKindOfClass:NSString.class]) event[@"documentToken"] = payload[@"documentToken"];
      for (NSString *key in @[@"changeSequence", @"mediaRevision"]) {
        if ([payload[key] isKindOfClass:NSNumber.class]) event[key] = payload[key];
      }
      self.onDocumentChange(event);
    }
  }
}
- (void)handleNavigationFailure:(WKNavigation *)navigation webView:(WKWebView *)webView error:(NSError *)error
{
  if (webView != _webView || navigation != _currentNavigation || (error.code == NSURLErrorCancelled && [error.domain isEqualToString:NSURLErrorDomain])) return;
  NSLog(@"[DPEditor] navigation-failed code=%ld", (long)error.code);
  [self recoverBeforeEditingForEvent:@"navigation-failed"];
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error
{
  [self handleNavigationFailure:navigation webView:webView error:error];
}
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error
{
  [self handleNavigationFailure:navigation webView:webView error:error];
}
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation
{
  if (webView != _webView || navigation != _currentNavigation) return;
  NSLog(@"[DPEditor] navigation-finished");
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView
{
  if (webView != _webView) return;
  NSLog(@"[DPEditor] web-content-terminated");
  [self recoverBeforeEditingForEvent:@"web-content-terminated"];
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler
{
  if (webView != _webView) {
    decisionHandler(WKNavigationActionPolicyCancel);
    return;
  }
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
  // WKWebView must not replace the editor with a Finder drop, including
  // a local HTML document. loadHTMLString: uses the about:blank document.
  decisionHandler((!url || [url.scheme.lowercaseString isEqualToString:@"about"]) ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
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
RCT_EXPORT_VIEW_PROPERTY(active, BOOL)
RCT_EXPORT_VIEW_PROPERTY(visibleViewport, NSString)
RCT_EXPORT_VIEW_PROPERTY(mediaState, NSString)
RCT_EXPORT_VIEW_PROPERTY(documentPatch, NSString)
RCT_EXPORT_VIEW_PROPERTY(onMediaAction, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onDocumentChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onHeightChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onScrollAttempt, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onCaretChange, RCTDirectEventBlock)
RCT_EXPORT_VIEW_PROPERTY(onDraftCollapse, RCTDirectEventBlock)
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
