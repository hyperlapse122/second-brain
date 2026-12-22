import { Button, ContextMenu, HStack, Image, Spacer, SwipeActions, Text, VStack } from "@expo/ui/swift-ui";
import { accessibilityAddTraits, accessibilityHint, accessibilityLabel, accessibilityValue, buttonStyle, contentShape, fixedSize, font, foregroundStyle, frame, labelStyle, lineLimit, listRowBackground, shapes } from "@expo/ui/swift-ui/modifiers";
import { useWindowDimensions } from "react-native";
import { symbols } from "./icons";
import type { RowProps } from "./row.types";
import { useTheme } from "./theme";

const secondary = foregroundStyle({ type: "hierarchical", style: "secondary" });

export function Row({ title, subtitle, detail, icon, value, chevron, selected, tone, titleLines = 3, accessibilityHint: hint, onPress, actions, task }: RowProps) {
  const theme = useTheme();
  const scale = Math.max(useWindowDimensions().fontScale, 1);
  const body = (
    <HStack spacing={12} modifiers={[frame({ maxWidth: Infinity, minHeight: 44, alignment: "leading" }), contentShape(shapes.rectangle())]}>
      {icon ? <Image systemName={symbols[icon].ios} modifiers={[font({ textStyle: "body" })]} /> : null}
      <VStack alignment="leading" spacing={3}>
        <Text modifiers={[lineLimit(Math.ceil(titleLines * scale)), ...(tone && tone !== "text" ? [foregroundStyle(theme[tone])] : [])]}>{title}</Text>
        {subtitle ? <Text modifiers={[font({ textStyle: "footnote" }), secondary, lineLimit(Math.ceil(3 * scale))]}>{subtitle}</Text> : null}
        {detail ? <Text modifiers={[font({ textStyle: "footnote" }), secondary, fixedSize({ horizontal: false, vertical: true })]}>{detail}</Text> : null}
      </VStack>
      <Spacer minLength={0} />
      {value ? <Text modifiers={[secondary]}>{value}</Text> : null}
      {chevron ? <Image systemName={symbols.chevron.ios} modifiers={[font({ textStyle: "caption" }), secondary]} /> : null}
    </HStack>
  );
  const trigger = (
    <HStack modifiers={[
      ...(selected ? [listRowBackground(theme.fill), accessibilityAddTraits(["isSelected"])] : []),
    ]}>
      {task ? (
        <Button
          label={`${title} 완료`}
          systemImage={symbols[task.done ? "taskDone" : "taskOpen"].ios}
          onPress={task.toggle}
          modifiers={[buttonStyle("borderless"), labelStyle("iconOnly"), frame({ minWidth: 44, minHeight: 44 }), accessibilityLabel(`${title} 완료`), accessibilityValue(task.done ? "완료됨" : "미완료")]}
        />
      ) : null}
      {onPress ? <Button onPress={onPress} modifiers={[buttonStyle("plain"), ...(hint ? [accessibilityHint(hint)] : [])]}>{body}</Button> : body}
    </HStack>
  );
  if (!actions?.length) return trigger;
  const menu = actions.map((action) => (
    <Button key={action.icon} label={action.label} systemImage={action.icon} role={action.destructive ? "destructive" : "default"} onPress={action.run} />
  ));
  return (
    <SwipeActions>
      <ContextMenu>
        <ContextMenu.Trigger>{trigger}</ContextMenu.Trigger>
        <ContextMenu.Items>{menu}</ContextMenu.Items>
      </ContextMenu>
      <SwipeActions.Actions edge="trailing" allowsFullSwipe={false}>{menu}</SwipeActions.Actions>
    </SwipeActions>
  );
}
