import { Host } from "@expo/ui";
import { Box, LazyColumn, LoadingIndicator, PullToRefreshBox, Text, TextButton } from "@expo/ui/jetpack-compose";
import { fillMaxSize, onGloballyPositioned, padding, scrollDismissesKeyboard, semantics, size } from "@expo/ui/jetpack-compose/modifiers";
import { useCallback, useRef, useState } from "react";
import { Confirmation } from "./confirmation";
import type { GroupedListProps } from "./grouped.types";
import { usePaneInsets } from "./insets";
import { useTheme } from "./theme";

export type { Section } from "./grouped.types";

export function GroupedList<T>({ sections, keyExtractor, renderRow, header, onRefresh, nextPage, loadingMore, confirmation, onDismissConfirmation }: GroupedListProps<T>) {
  const insets = usePaneInsets();
  const theme = useTheme();
  const [refreshing, setRefreshing] = useState(false);
  const lastRequestedCursor = useRef<string | null>(null);
  const renderItem = useCallback(({ item }: { item: T }) => <>{renderRow(item)}</>, [renderRow]);
  const list = (
    <LazyColumn modifiers={[fillMaxSize(), scrollDismissesKeyboard()]} contentPadding={{ start: insets.left, end: insets.right, bottom: 96 }}>
      {header ? <Text color={theme.secondary} modifiers={[padding(16, 12, 16, 8)]}>{header}</Text> : null}
      {sections.flatMap((section) => [
        section.title ? <Text key={section.key + "-title"} color={theme.accent} style={{ typography: "titleSmall" }} modifiers={[padding(16, 20, 16, 8)]}>{section.title}</Text> : null,
        <LazyColumn.Items key={section.key} data={section.data} keyExtractor={(item) => `${section.key}:${keyExtractor(item)}`}>{renderItem}</LazyColumn.Items>,
        section.footer ? <Text key={section.key + "-footer"} color={theme.secondary} modifiers={[padding(16, 8, 16, 12)]}>{section.footer}</Text> : null,
      ])}
      {nextPage ? (
        nextPage.failed ? (
          <TextButton onClick={nextPage.load}><Text>다음 페이지 다시 시도</Text></TextButton>
        ) : (
          <Box key={nextPage.cursor} modifiers={[
            size(1, 1),
            onGloballyPositioned(() => {
              if (lastRequestedCursor.current === nextPage.cursor) return;
              lastRequestedCursor.current = nextPage.cursor;
              nextPage.load();
            }),
          ]} />
        )
      ) : null}
      {loadingMore ? <LoadingIndicator modifiers={[semantics({ contentDescription: "더 불러오는 중" })]} /> : null}
    </LazyColumn>
  );
  return (
    <Host style={{ flex: 1 }}>
      <Confirmation prompt={confirmation} onDismiss={onDismissConfirmation}>
        {onRefresh ? (
          <PullToRefreshBox
            modifiers={[fillMaxSize()]}
            isRefreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void onRefresh().catch(() => {}).finally(() => {
                lastRequestedCursor.current = null;
                setRefreshing(false);
              });
            }}
          >
            {list}
          </PullToRefreshBox>
        ) : list}
      </Confirmation>
    </Host>
  );
}
