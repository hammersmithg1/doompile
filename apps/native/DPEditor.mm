#import <TargetConditionals.h>
#import <React/RCTView.h>
#import <React/RCTViewManager.h>
#import <WebKit/WebKit.h>
#if TARGET_OS_OSX
#import <AppKit/AppKit.h>
#else
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import <string.h>
#endif

#if !TARGET_OS_OSX
// Opt-in diagnostics for the two native draft inputs. Nothing is installed in
// ordinary launches, and logs contain lengths/ranges only, never note text.
static UIView *DPInputTraceHost(UIView *view)
{
  for (UIView *candidate = view; candidate; candidate = candidate.superview) {
    // Fabric forwards testID to its accessibilityElement, which is the backed
    // UITextField/UITextView. Keep the component as host for its event counters.
    Ivar backing = class_getInstanceVariable(candidate.class, "_backedTextInputView");
    if (!backing) continue;
    UIView *input = object_getIvar(candidate, backing);
    NSString *identifier = input.accessibilityIdentifier ?: candidate.accessibilityIdentifier;
    if ([identifier isEqualToString:@"daily-task-input"] || [identifier isEqualToString:@"daily-composer"]) {
      return candidate;
    }
  }
  return nil;
}

static UIView<UITextInput> *DPInputTraceBacking(UIView *view)
{
  if ([view isKindOfClass:UITextField.class] || [view isKindOfClass:UITextView.class]) {
    return (UIView<UITextInput> *)view;
  }
  Ivar backing = class_getInstanceVariable(view.class, "_backedTextInputView");
  return backing ? object_getIvar(view, backing) : nil;
}

static NSUInteger DPInputTraceCount(UIView *host)
{
  NSUInteger count = NSNotFound;
  Ivar variable = class_getInstanceVariable(host.class, "_mostRecentEventCount");
  if (variable && strcmp(ivar_getTypeEncoding(variable), @encode(NSUInteger)) == 0) {
    memcpy(&count, (const uint8_t *)(__bridge const void *)host + ivar_getOffset(variable), sizeof(count));
  }
  return count;
}

static BOOL DPInputTraceFromJS(UIView *host)
{
  BOOL fromJS = NO;
  Ivar variable = class_getInstanceVariable(host.class, "_comingFromJS");
  if (variable && strcmp(ivar_getTypeEncoding(variable), @encode(BOOL)) == 0) {
    memcpy(&fromJS, (const uint8_t *)(__bridge const void *)host + ivar_getOffset(variable), sizeof(fromJS));
  }
  return fromJS;
}

static NSInteger DPInputTraceOffset(id<UITextInput> input, UITextPosition *position)
{
  return position ? [input offsetFromPosition:input.beginningOfDocument toPosition:position] : -1;
}

static void DPLogInputTrace(UIView *view, NSString *source, NSInteger incomingLength, UITextRange *incomingRange)
{
  UIView *host = DPInputTraceHost(view);
  if (!host) return;
  UIView<UITextInput> *input = DPInputTraceBacking(view) ?: DPInputTraceBacking(host);
  if (!input) return;
  NSUInteger length = [input isKindOfClass:UITextField.class]
      ? ((UITextField *)input).text.length : ((UITextView *)input).text.length;
  UITextRange *selection = input.selectedTextRange;
  UITextRange *marked = input.markedTextRange;
  NSString *identifier = input.accessibilityIdentifier ?: host.accessibilityIdentifier;
  static NSUInteger sequence = 0;
  NSLog(@"[DPInputTrace] seq=%lu t=%.6f source=%@ id=%@ input=%p host=%p count=%lu fromJS=%d length=%lu selection=%ld:%ld marked=%ld:%ld incomingLength=%ld incomingRange=%ld:%ld",
        (unsigned long)++sequence, NSProcessInfo.processInfo.systemUptime, source, identifier,
        input, host, (unsigned long)DPInputTraceCount(host), DPInputTraceFromJS(host), (unsigned long)length,
        (long)DPInputTraceOffset(input, selection.start), (long)DPInputTraceOffset(input, selection.end),
        (long)DPInputTraceOffset(input, marked.start), (long)DPInputTraceOffset(input, marked.end),
        (long)incomingLength, (long)DPInputTraceOffset(input, incomingRange.start), (long)DPInputTraceOffset(input, incomingRange.end));
}

static void DPTraceInputObjectMethod(Class cls, SEL selector, NSString *source, NSInteger kind)
{
  Method method = class_getInstanceMethod(cls, selector);
  if (!method) return;
  IMP original = method_getImplementation(method);
  IMP traced = imp_implementationWithBlock(^(UIView *view, id value) {
    NSInteger length = kind == 2 ? -1 : (NSInteger)[value length];
    UITextRange *range = kind == 2 ? value : nil;
    DPLogInputTrace(view, [source stringByAppendingString:@".before"], length, range);
    ((void (*)(id, SEL, id))original)(view, selector, value);
    DPLogInputTrace(view, [source stringByAppendingString:@".after"], length, range);
  });
  class_replaceMethod(cls, selector, traced, method_getTypeEncoding(method));
}

static void DPTraceInputVoidMethod(Class cls, SEL selector, NSString *source)
{
  Method method = class_getInstanceMethod(cls, selector);
  if (!method) return;
  IMP original = method_getImplementation(method);
  IMP traced = imp_implementationWithBlock(^(UIView *view) {
    DPLogInputTrace(view, [source stringByAppendingString:@".before"], -1, nil);
    ((void (*)(id, SEL))original)(view, selector);
    DPLogInputTrace(view, [source stringByAppendingString:@".after"], -1, nil);
  });
  class_replaceMethod(cls, selector, traced, method_getTypeEncoding(method));
}

static void DPTraceInputReplacement(Class cls)
{
  SEL selector = @selector(replaceRange:withText:);
  Method method = class_getInstanceMethod(cls, selector);
  if (!method) return;
  IMP original = method_getImplementation(method);
  IMP traced = imp_implementationWithBlock(^(UIView *view, UITextRange *range, NSString *text) {
    DPLogInputTrace(view, @"uikit.replace.before", (NSInteger)text.length, range);
    ((void (*)(id, SEL, UITextRange *, NSString *))original)(view, selector, range, text);
    DPLogInputTrace(view, @"uikit.replace.after", (NSInteger)text.length, nil);
  });
  class_replaceMethod(cls, selector, traced, method_getTypeEncoding(method));
}

static void DPTraceInputChangeRequest(Class cls)
{
  SEL selector = NSSelectorFromString(@"textInputShouldChangeText:inRange:");
  Method method = class_getInstanceMethod(cls, selector);
  if (!method) return;
  IMP original = method_getImplementation(method);
  IMP traced = imp_implementationWithBlock(^NSString *(UIView *view, NSString *text, NSRange range) {
    NSString *source = [NSString stringWithFormat:@"fabric.shouldChange[%lu:%lu]", (unsigned long)range.location, (unsigned long)range.length];
    DPLogInputTrace(view, [source stringByAppendingString:@".before"], (NSInteger)text.length, nil);
    NSString *result = ((NSString *(*)(id, SEL, NSString *, NSRange))original)(view, selector, text, range);
    DPLogInputTrace(view, [source stringByAppendingString:@".after"], result ? (NSInteger)result.length : -1, nil);
    return result;
  });
  class_replaceMethod(cls, selector, traced, method_getTypeEncoding(method));
}

static void DPTraceInputCommand(Class cls)
{
  SEL selector = NSSelectorFromString(@"setTextAndSelection:value:start:end:");
  Method method = class_getInstanceMethod(cls, selector);
  if (!method) return;
  IMP original = method_getImplementation(method);
  IMP traced = imp_implementationWithBlock(^(UIView *view, NSInteger count, NSString *value, NSInteger start, NSInteger end) {
    NSString *source = [NSString stringWithFormat:@"fabric.command[count=%ld selection=%ld:%ld]", (long)count, (long)start, (long)end];
    DPLogInputTrace(view, [source stringByAppendingString:@".before"], value ? (NSInteger)value.length : -1, nil);
    ((void (*)(id, SEL, NSInteger, NSString *, NSInteger, NSInteger))original)(view, selector, count, value, start, end);
    DPLogInputTrace(view, [source stringByAppendingString:@".after"], value ? (NSInteger)value.length : -1, nil);
  });
  class_replaceMethod(cls, selector, traced, method_getTypeEncoding(method));
}

@interface DPInputTraceInstaller : NSObject
@end

@implementation DPInputTraceInstaller
+ (void)load
{
  if (![NSProcessInfo.processInfo.arguments containsObject:@"--doompile-input-trace"]) return;
  for (NSString *name in @[@"RCTUITextField", @"RCTUITextView"]) {
    Class cls = NSClassFromString(name);
    if (!cls) continue;
    DPTraceInputObjectMethod(cls, @selector(insertText:), @"uikit.insert", 0);
    DPTraceInputObjectMethod(cls, @selector(setText:), @"uikit.setText", 0);
    DPTraceInputObjectMethod(cls, @selector(setAttributedText:), @"uikit.setAttributedText", 1);
    DPTraceInputObjectMethod(cls, @selector(setSelectedTextRange:), @"uikit.selection", 2);
    DPTraceInputVoidMethod(cls, @selector(deleteBackward), @"uikit.delete");
    DPTraceInputReplacement(cls);
  }
  Class component = NSClassFromString(@"RCTTextInputComponentView");
  if (component) {
    DPTraceInputObjectMethod(component, NSSelectorFromString(@"_setAttributedString:"), @"fabric.attributedWrite", 1);
    DPTraceInputVoidMethod(component, NSSelectorFromString(@"textInputDidChange"), @"fabric.change");
    DPTraceInputVoidMethod(component, NSSelectorFromString(@"textInputDidChangeSelection"), @"fabric.selectionChange");
    DPTraceInputVoidMethod(component, NSSelectorFromString(@"_updateState"), @"fabric.updateState");
    DPTraceInputChangeRequest(component);
    DPTraceInputCommand(component);
  }
  NSLog(@"[DPInputTrace] installed field=%d view=%d component=%d; payloads are lengths and ranges only",
        NSClassFromString(@"RCTUITextField") != Nil, NSClassFromString(@"RCTUITextView") != Nil, component != Nil);
}
@end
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
  NSString *bridge = [NSString stringWithFormat:@"window.ReactNativeWebView={postMessage:function(value){window.webkit.messageHandlers.doompile.postMessage({generation:%lu,payload:value})}};", (unsigned long)_loadGeneration];
  WKUserContentController *controller = _webView.configuration.userContentController;
  [controller removeAllUserScripts];
  [controller addUserScript:[[WKUserScript alloc] initWithSource:bridge injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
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
    if (self.onReady) self.onReady(@{});
  }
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
  if (message.webView != _webView || !message.frameInfo.isMainFrame || ![message.body isKindOfClass:NSDictionary.class]) return;
  NSDictionary *envelope = message.body;
  if (![envelope[@"generation"] isKindOfClass:NSNumber.class] || [envelope[@"generation"] unsignedIntegerValue] != _loadGeneration || ![envelope[@"payload"] isKindOfClass:NSString.class]) return;
  NSData *data = [envelope[@"payload"] dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *payload = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![payload isKindOfClass:NSDictionary.class]) return;
  if ([payload[@"type"] isEqual:@"ready"]) {
    [self markBridgeReady];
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
  if ([content isKindOfClass:NSString.class]) {
    _documentChanged = YES;
    [self markBridgeReady];
    if (self.onDocumentChange) self.onDocumentChange(@{@"content": content, @"text": [payload[@"text"] isKindOfClass:NSString.class] ? payload[@"text"] : @""});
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
