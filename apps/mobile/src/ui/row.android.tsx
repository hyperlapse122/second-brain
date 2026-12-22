import { Checkbox, Column, DropdownMenu, DropdownMenuItem, FlowRow, HorizontalPager, type HorizontalPagerHandle, Icon, ListItem, Text, TextButton } from "@expo/ui/jetpack-compose";
import { clickable, combinedClickable, fillMaxWidth, height, onGloballyPositioned, semantics } from "@expo/ui/jetpack-compose/modifiers";
import inbox from "@expo/material-symbols/inbox.xml";
import project from "@expo/material-symbols/flag.xml";
import area from "@expo/material-symbols/layers.xml";
import resource from "@expo/material-symbols/library_books.xml";
import all from "@expo/material-symbols/notes.xml";
import note from "@expo/material-symbols/description.xml";
import waiting from "@expo/material-symbols/upload.xml";
import failed from "@expo/material-symbols/error.xml";
import { useRef, useState } from "react";
import { useWindowDimensions, type ImageSourcePropType } from "react-native";
import type { SymbolName } from "./icons";
import type { RowProps } from "./row.types";
import { useTheme } from "./theme";

const rowIcons: Partial<Record<SymbolName, ImageSourcePropType>> = { inbox, project, area, resource, all, note, waiting, failed };

export function Row({ title, subtitle, detail, icon, value, selected, tone, titleLines = 3, onPress, actions, task }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const theme = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const scale = Math.max(fontScale, 1);
  const pager = useRef<HorizontalPagerHandle>(null);
  const measurementKey = JSON.stringify([width, fontScale, title, subtitle, detail, value, titleLines]);
  const [measurement, setMeasurement] = useState<{ key: string; height: number } | null>(null);
  const measuredHeight = measurement?.key === measurementKey ? measurement.height : null;
  const source = icon ? rowIcons[icon] : undefined;
  const leading = task ? (
    <Checkbox value={task.done} onCheckedChange={task.toggle} modifiers={[semantics({ contentDescription: `${title} 완료` })]} />
  ) : source ? (
    <Icon source={source} size={24} />
  ) : null;
  const modifiers = [fillMaxWidth()];
  if (actions?.length && onPress) modifiers.push(combinedClickable({ onClick: onPress, onLongClick: () => setExpanded(true) }));
  else if (onPress) modifiers.push(clickable(onPress));
  if (actions?.length && measuredHeight === null) {
    modifiers.push(onGloballyPositioned(({ height: rowHeight }) => {
      if (rowHeight > 0) setMeasurement({ key: measurementKey, height: Math.ceil(rowHeight) });
    }));
  }
  const row = (
    <ListItem modifiers={modifiers} colors={{ containerColor: selected ? theme.fill : theme.surface }}>
      <ListItem.HeadlineContent>
        <Text maxLines={Math.ceil(titleLines * scale)} {...(tone && tone !== "text" ? { color: theme[tone] } : {})}>{title}</Text>
      </ListItem.HeadlineContent>
      {leading ? <ListItem.LeadingContent>{leading}</ListItem.LeadingContent> : null}
      {value ? <ListItem.TrailingContent><Text>{value}</Text></ListItem.TrailingContent> : null}
      {subtitle || detail ? (
        <ListItem.SupportingContent>
          <Column>
            {subtitle ? <Text maxLines={Math.ceil(3 * scale)}>{subtitle}</Text> : null}
            {detail ? <Text>{detail}</Text> : null}
          </Column>
        </ListItem.SupportingContent>
      ) : null}
    </ListItem>
  );
  if (!actions?.length) return row;
  const menu = (
    <DropdownMenu expanded={expanded} onDismissRequest={() => setExpanded(false)} modifiers={[fillMaxWidth()]}>
      <DropdownMenu.Trigger>{row}</DropdownMenu.Trigger>
      <DropdownMenu.Items>
        {actions.map((action) => (
          <DropdownMenuItem key={action.icon} onClick={() => { setExpanded(false); action.run(); }}>
            <DropdownMenuItem.Text><Text {...(action.destructive ? { color: theme.destructive } : {})}>{action.label}</Text></DropdownMenuItem.Text>
          </DropdownMenuItem>
        ))}
      </DropdownMenu.Items>
    </DropdownMenu>
  );

  // A lazy vertical list supplies an unbounded height. Size the pager from its first page.
  if (measuredHeight === null) return menu;
  return (
    <HorizontalPager ref={pager} modifiers={[fillMaxWidth(), height(measuredHeight)]}>
      {menu}
      <FlowRow horizontalArrangement="center" verticalArrangement="center" modifiers={[fillMaxWidth(), height(measuredHeight)]}>
        {actions.map((action) => (
          <TextButton key={action.icon} onClick={() => {
            void pager.current?.scrollToPage(0).catch(() => {});
            action.run();
          }}>
            <Text {...(action.destructive ? { color: theme.destructive } : {})}>{action.icon === "sparkles" ? "제안 수락" : action.label}</Text>
          </TextButton>
        ))}
      </FlowRow>
    </HorizontalPager>
  );
}
