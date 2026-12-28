#import <React/RCTView.h>
#import <React/RCTViewManager.h>
#import <React/UIView+React.h>
#import <UIKit/UIKit.h>

// The previous screen stays in the React tree. Only move our own container,
// without snapshots or a JS round trip on every frame.
@interface DPBackLayerView : RCTView <UIGestureRecognizerDelegate>
@property (nonatomic, assign) BOOL swipeEnabled;
@property (nonatomic, assign) CGFloat edgeWidth;
@property (nonatomic, copy) RCTDirectEventBlock onBackSwipe;
@end

@implementation DPBackLayerView {
  UIScreenEdgePanGestureRecognizer *_edge;
  UIView *_shade;
  UIView *_page;
  CGFloat _width;
  BOOL _settling;
  BOOL _reduceMotion;
  NSUInteger _generation;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  if ((self = [super initWithFrame:frame])) {
    _edge = [[UIScreenEdgePanGestureRecognizer alloc] initWithTarget:self action:@selector(pan:)];
    _edge.edges = UIRectEdgeLeft;
    _edge.maximumNumberOfTouches = 1;
    // Let the edge pan decide before delivering an ordinary tap.
    _edge.delaysTouchesBegan = YES;
    _edge.delegate = self;
    _edge.enabled = NO;
    _shade = [[UIView alloc] initWithFrame:self.bounds];
    _shade.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _shade.userInteractionEnabled = NO;
    _shade.backgroundColor = UIColor.blackColor;
    _shade.alpha = 0;
    [self addSubview:_shade];
    // Fabric can recycle the child before this layer leaves the window. A
    // transform on the child would shift an unrelated view (e.g. a menu)
    // by a full screen the next time it was mounted.
    _page = [[UIView alloc] initWithFrame:self.bounds];
    _page.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    [self addSubview:_page];
    [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(interrupt:)
                                                 name:UIApplicationWillResignActiveNotification object:nil];
  }
  return self;
}

- (void)didUpdateReactSubviews
{
  for (UIView *child in self.reactSubviews) {
    if (child.superview != _page) [_page addSubview:child];
  }
}

- (void)resetTransition
{
  ++_generation;
  _width = 0;
  _settling = NO;
  [_page.layer removeAllAnimations];
  _page.transform = CGAffineTransformIdentity;
  _page.alpha = 1;
  _page.layer.shadowOpacity = 0;
  _page.layer.shadowPath = nil;
  [_shade.layer removeAllAnimations];
  _shade.alpha = 0;
}

- (void)interrupt:(NSNotification *)notification
{
  _edge.enabled = NO;
  [self resetTransition];
  _edge.enabled = _swipeEnabled;
}

- (void)setSwipeEnabled:(BOOL)enabled
{
  if (_swipeEnabled == enabled) return;
  _swipeEnabled = enabled;
  _edge.enabled = enabled;
  if (!enabled) [self resetTransition];
}

- (void)willMoveToWindow:(UIWindow *)window
{
  if (window != self.window) {
    [_edge.view removeGestureRecognizer:_edge];
    [self resetTransition];
    // Outside React's touch surface so a recognized swipe cancels presses
    // and row actions. No transparent hit target covering the editor edge.
    [window addGestureRecognizer:_edge];
  }
  [super willMoveToWindow:window];
}

- (void)layoutSubviews
{
  [super layoutSubviews];
  if (_width && _width != self.bounds.size.width) [self interrupt:nil];
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)gesture shouldReceiveTouch:(UITouch *)touch
{
  // Sheets and menus live outside this layer, even when they fill the window.
  return !_settling && self.onBackSwipe && touch.type == UITouchTypeDirect &&
      [touch.view isDescendantOfView:self] && [touch locationInView:self.window].x <= self.edgeWidth;
}

- (BOOL)gestureRecognizerShouldBegin:(UIGestureRecognizer *)gesture
{
  CGPoint velocity = [_edge velocityInView:self];
  return self.swipeEnabled && !_settling && self.bounds.size.width > 0 &&
      self.reactSubviews.count == 1 && velocity.x > fabs(velocity.y);
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)gesture
    shouldBeRequiredToFailByGestureRecognizer:(UIGestureRecognizer *)other
{
  // Let a vertical scroll through as soon as the edge recognizer declines.
  return [other isKindOfClass:UIPanGestureRecognizer.class] && [other.view isDescendantOfView:self];
}

- (void)showProgress:(CGFloat)progress
{
  if (_reduceMotion) {
    _page.alpha = 1 - progress;
  } else {
    _page.transform = CGAffineTransformMakeTranslation(progress * _width, 0);
    _shade.alpha = (1 - progress) * 0.13;
  }
}

- (void)pan:(UIScreenEdgePanGestureRecognizer *)gesture
{
  if (gesture.state == UIGestureRecognizerStateBegan) {
    _width = self.bounds.size.width;
    _reduceMotion = UIAccessibilityIsReduceMotionEnabled();
    if (!_reduceMotion) {
      CALayer *layer = _page.layer;
      layer.shadowPath = [UIBezierPath bezierPathWithRect:self.bounds].CGPath;
      layer.shadowOffset = CGSizeMake(-3, 0);
      layer.shadowRadius = 9;
      layer.shadowOpacity = 0.15;
    }
  }
  if (!_width || _settling) return;
  CGFloat distance = MIN(_width, MAX(0, [gesture translationInView:self].x));
  CGFloat progress = distance / _width;
  if (gesture.state == UIGestureRecognizerStateBegan || gesture.state == UIGestureRecognizerStateChanged) {
    [self showProgress:progress];
    return;
  }
  CGFloat velocity = [gesture velocityInView:self].x;
  BOOL finish = gesture.state == UIGestureRecognizerStateEnded && velocity > -250 &&
      (progress >= 0.42 || (distance >= 24 && velocity > 600 && distance + velocity * 0.18 >= _width * 0.42));
  _settling = YES;
  NSUInteger generation = _generation;
  NSTimeInterval duration = _reduceMotion ? 0.12 : 0.09 + 0.16 * (finish ? 1 - progress : progress);
  [UIView animateWithDuration:duration delay:0 options:UIViewAnimationOptionCurveEaseOut
      animations:^{ [self showProgress:finish ? 1 : 0]; }
      completion:^(BOOL completed) {
        if (generation != self->_generation) return;
        // A commit removes this keyed layer. Keep it offscreen until React
        // does so, and never pop another route on a late completion.
        if (completed && finish && self.window && self.swipeEnabled && self.onBackSwipe) {
          self.onBackSwipe(@{});
        } else {
          [self resetTransition];
        }
      }];
}
@end

@interface DPBackLayerManager : RCTViewManager
@end
@implementation DPBackLayerManager
RCT_EXPORT_MODULE(DPBackLayer)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (RCTView *)view { return [DPBackLayerView new]; }
RCT_EXPORT_VIEW_PROPERTY(swipeEnabled, BOOL)
RCT_EXPORT_VIEW_PROPERTY(edgeWidth, CGFloat)
RCT_EXPORT_VIEW_PROPERTY(onBackSwipe, RCTDirectEventBlock)
@end
