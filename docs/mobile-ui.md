# Mobile screen rendering

Expo Router owns the native tabs, stacks, search bar, and sheet routes. Screen content uses the SDK 58 Expo UI package on iOS and Android.

| Screen | Native content | React Native boundary |
| --- | --- | --- |
| Today | SwiftUI List or Compose LazyColumn, with section rows, refresh, note actions, and task controls | Navigation and the wide list and detail layout |
| Notes, Inbox, and container lists | Recycled SwiftUI and Compose rows with native refresh. Inbox and container lists load the next cursor near the bottom and show a retry action after a failed page. | Navigation and the wide list and detail layout |
| Search | Recycled native result rows beneath the Expo Router search bar | Empty-state layout and the wide list and detail layout |
| Note detail | Native Expo Router actions and progress indicator | The detail scroll view, metadata and selectable Markdown. The Markdown renderer handles link presses and long text selection in one scroll surface. |
| New note | A form with multiline input, workspace picker, and discard dialog. iOS opens it from the existing toolbar. Android uses a Material floating action button. | Expo Router sheet and draft state |
| Settings and Move | Native groups, rows, workspace pickers, and sign-out confirmation | Expo Router modal routes |
| Send queue | Native rows and removal confirmation | Selectable text in an RNHostView. Share import errors still use React Native’s system alert. |
| Sign-in | Platform-native input and controls | App session, keyboard and navigation coordination |
| Loading, errors, and undo | SwiftUI ProgressView or Compose LoadingIndicator, plus a Material Snackbar on Android | Empty-state layout and the iOS undo banner |

iOS note triage uses ContextMenu and trailing SwipeActions. On Android, a long press opens a Compose DropdownMenu and a horizontal swipe reveals an actions page in a Compose HorizontalPager. Both platforms also have note actions in the toolbar.

Universal List materializes its children. The installed SDK provides separate, recycled data variants through List.ForEach on iOS and LazyColumn.Items on Android. The note key identifies each row and resets its menu and pager state when a slot is reused. Pagination markers use the server’s next cursor. Switching the workspace or container resets the list and its pagination state.

ArrangementView requires iOS 27.1 or later and the iOS 27.1 SDK. On older builds, the Expo UI wrapper renders its children without arranging them. The existing responsive split layout handles narrow and unfolded widths, stays outside the native navigation tree, and hands the selected note back to the native stack when the window narrows.

Physical-device verification remains open. Use a 1,000-note Inbox and compare scroll frame times, peak memory, and cursor loading against the prior release. Check light and dark appearance at the largest text size on iPhone, iPhone Duo while folded, unfolded and transitioning, and Android. With VoiceOver and TalkBack, verify search, opening a note, creating a note, Inbox triage, and undo. Include multiline input, keyboard dismissal, failed page retries, and a fold transition while viewing a note.
