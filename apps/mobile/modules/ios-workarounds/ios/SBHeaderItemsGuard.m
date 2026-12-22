#import <UIKit/UIKit.h>
#import <objc/runtime.h>

/*
 * Works around the header buttons appearing twice on the search tab of iPhone Duo.
 *
 * react-native-screens clears a navigation item's buttons, sets its search controller, and then appends the buttons to
 * what is there. On Duo that can run the same update again from inside, which appends a set of its own first. So an
 * append now replaces the buttons an earlier one left. Remove once react-native-screens no longer appends twice.
 */
@interface SBHeaderItemsGuard : NSObject
@end

@implementation SBHeaderItemsGuard

+ (void)load
{
  SEL selector = NSSelectorFromString(@"barButtonItemsFromConfigs:withCurrentItems:");
  Method method = class_getInstanceMethod(NSClassFromString(@"RNSScreenStackHeaderConfig"), selector);
  Class added = NSClassFromString(@"RNSBarButtonItem");
  if (!method || !added) {
    return;
  }
  typedef NSArray *(*Append)(id, SEL, NSArray *, NSArray *);
  Append append = (Append)method_getImplementation(method);

  method_setImplementation(method, imp_implementationWithBlock(^NSArray *(id config, NSArray *configs, NSArray *current) {
    if (configs.count > 0) {
      NSPredicate *others = [NSPredicate predicateWithBlock:^BOOL(id item, NSDictionary *bindings) {
        return ![item isKindOfClass:added];
      }];
      current = [current filteredArrayUsingPredicate:others];
    }
    return append(config, selector, configs, current);
  }));
}

@end
