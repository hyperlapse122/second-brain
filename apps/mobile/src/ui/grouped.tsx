import { useState, type ReactElement, type ReactNode } from "react";
import { Platform, RefreshControl, SectionList, StyleSheet, View } from "react-native";
import { usePaneInsets } from "./insets";
import { Txt } from "./text";
import { useTheme } from "./theme";

export interface Section<T> {
  key: string;
  title?: string;
  footer?: string;
  data: readonly T[];
}

const RADIUS = Platform.OS === "ios" ? 24 : 20;

/** An inset grouped list: the system's look for settings and overviews on iOS, segmented cards on Android. */
export function GroupedList<T>({
  sections,
  keyExtractor,
  renderRow,
  header,
  footer,
  onRefresh,
  onEndReached,
  keyboardInsets = false,
}: {
  sections: readonly Section<T>[];
  keyExtractor: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  header?: ReactElement | null;
  footer?: ReactElement | null;
  onRefresh?: () => Promise<unknown>;
  onEndReached?: () => void;
  /**
   * For a list under a keyboard. Only there: it also moves a list that appears while the sign-in sheet closes,
   * which leaves the first rows under the header.
   */
  keyboardInsets?: boolean;
}) {
  const theme = useTheme();
  const insets = usePaneInsets();
  const [refreshing, setRefreshing] = useState(false);
  const side = { marginLeft: insets.left + 16, marginRight: insets.right + 16 };
  return (
    <SectionList
      style={{ flex: 1, backgroundColor: theme.background }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets={keyboardInsets}
      contentContainerStyle={styles.content}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      stickySectionHeadersEnabled={false}
      sections={sections}
      keyExtractor={keyExtractor}
      {...(header ? { ListHeaderComponent: header } : {})}
      {...(footer ? { ListFooterComponent: footer } : {})}
      {...(onEndReached ? { onEndReached, onEndReachedThreshold: 0.6 } : {})}
      {...(onRefresh
        ? {
            refreshControl: (
              <RefreshControl
                refreshing={refreshing}
                tintColor={theme.secondary}
                onRefresh={() => {
                  setRefreshing(true);
                  void onRefresh().finally(() => setRefreshing(false));
                }}
              />
            ),
          }
        : {})}
      renderSectionHeader={({ section }) =>
        section.title ? (
          <Txt variant="footnote" tone="secondary" accessibilityRole="header" style={[styles.title, side]}>
            {section.title}
          </Txt>
        ) : (
          <View style={styles.gap} />
        )
      }
      renderSectionFooter={({ section }) =>
        section.footer ? (
          <Txt variant="footnote" tone="secondary" style={[styles.footer, side]}>
            {section.footer}
          </Txt>
        ) : null
      }
      renderItem={({ item, index, section }) => {
        const first = index === 0;
        const last = index === section.data.length - 1;
        return (
          <View
            style={[
              side,
              styles.cell,
              { backgroundColor: theme.surface },
              first && { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS },
              last && { borderBottomLeftRadius: RADIUS, borderBottomRightRadius: RADIUS },
              !first && (Platform.OS === "ios" ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator } : styles.segment),
            ]}
          >
            {renderRow(item)}
          </View>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 96 },
  cell: { overflow: "hidden" },
  segment: { marginTop: 2 },
  title: { marginTop: 24, marginBottom: 8, paddingHorizontal: 16, fontWeight: "600" },
  footer: { marginTop: 8, paddingHorizontal: 16 },
  gap: { height: 16 },
});
