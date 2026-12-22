#import <UIKit/UIKit.h>
#import <objc/runtime.h>

/*
 * Works around a deadlock, seen when iPhone Duo unfolds.
 *
 * UIKit's search field observes text storage edits on the main queue, and leaves that observer behind. React Native
 * makes text storages on the JavaScript thread to measure text, holding a lock while it does. Posting to the observer
 * makes the JavaScript thread wait for the main thread, and the main thread may be waiting for that lock.
 *
 * So a main-queue observer of these notifications now hears an edit made off the main thread later, without the
 * poster waiting. Remove once React Native includes https://github.com/react/react-native/pull/60891.
 */
@interface SBTextObserverGuard : NSObject
@end

@implementation SBTextObserverGuard

+ (void)load
{
  typedef id (*AddObserver)(id, SEL, NSNotificationName, id, NSOperationQueue *, void (^)(NSNotification *));
  SEL selector = @selector(addObserverForName:object:queue:usingBlock:);
  Method method = class_getInstanceMethod(NSNotificationCenter.class, selector);
  AddObserver add = (AddObserver)method_getImplementation(method);

  method_setImplementation(method, imp_implementationWithBlock(^id(NSNotificationCenter *center, NSNotificationName name, id object, NSOperationQueue *queue, void (^block)(NSNotification *)) {
    BOOL textEdit = [name isEqualToString:NSTextStorageDidProcessEditingNotification] || [name isEqualToString:NSTextStorageWillProcessEditingNotification];
    if (!textEdit || queue != NSOperationQueue.mainQueue) {
      return add(center, selector, name, object, queue, block);
    }
    void (^deliver)(NSNotification *) = [block copy];
    return add(center, selector, name, object, nil, ^(NSNotification *note) {
      if (NSThread.isMainThread) {
        deliver(note);
      } else {
        dispatch_async(dispatch_get_main_queue(), ^{
          deliver(note);
        });
      }
    });
  }));
}

@end
