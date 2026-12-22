import { Host } from "@expo/ui";
import { Button, List, ProgressView, Section, Spacer, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, font, foregroundStyle, listStyle, onAppear, refreshable, scrollDismissesKeyboard } from "@expo/ui/swift-ui/modifiers";
import { useCallback } from "react";
import { Confirmation } from "./confirmation";
import type { GroupedListProps } from "./grouped.types";
import { usePaneInsets } from "./insets";

export type { Section } from "./grouped.types";

export function GroupedList<T>({ sections, keyExtractor, renderRow, header, onRefresh, nextPage, loadingMore, keyboardInsets, confirmation, onDismissConfirmation }: GroupedListProps<T>) {
  const insets = usePaneInsets();
  const renderItem = useCallback(({ item }: { item: T }) => <>{renderRow(item)}</>, [renderRow]);
  return (
    <Host style={{ flex: 1, marginLeft: insets.left, marginRight: insets.right }} {...(keyboardInsets ? {} : { ignoreSafeArea: "keyboard" as const })}>
      <Confirmation prompt={confirmation} onDismiss={onDismissConfirmation}>
        <List modifiers={[listStyle("insetGrouped"), scrollDismissesKeyboard("interactively"), ...(onRefresh ? [refreshable(() => onRefresh().then(() => {}, () => {}))] : [])]}>
          {header ? <Text modifiers={[font({ textStyle: "footnote" }), foregroundStyle({ type: "hierarchical", style: "secondary" })]}>{header}</Text> : null}
          {sections.map((section) => (
            <Section key={section.key} {...(section.title ? { title: section.title } : {})} footer={section.footer ? <Text>{section.footer}</Text> : undefined}>
              <List.ForEach data={section.data} keyExtractor={keyExtractor}>{renderItem}</List.ForEach>
            </Section>
          ))}
          {nextPage ? (
            nextPage.failed ? <Button label="다음 페이지 다시 시도" onPress={nextPage.load} /> :
              <Spacer key={nextPage.cursor} modifiers={[onAppear(nextPage.load)]} />
          ) : null}
          {loadingMore ? <ProgressView modifiers={[accessibilityLabel("더 불러오는 중")]} /> : null}
        </List>
      </Confirmation>
    </Host>
  );
}
