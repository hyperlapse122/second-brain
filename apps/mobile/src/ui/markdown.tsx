import type { BlockNode, InlineNode, ListItemNode } from "@tanstack/markdown";
import { parseMarkdown } from "@tanstack/markdown/parser";
import { useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { linkCitations, linkTarget } from "../core/links";
import { openExternal } from "./open-link";
import { Txt } from "./text";
import { useTheme, type Theme } from "./theme";

interface Context {
  theme: Theme;
  origin: string;
  openNote: (id: string) => void;
}

const mono = Platform.OS === "ios" ? "Menlo" : "monospace";
const MIN_COLUMN = 110;

function inline(nodes: InlineNode[], context: Context): React.ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
      case "inlineHtml":
        return node.value;
      case "break":
        return "\n";
      case "inlineCode":
        return (
          <Text key={index} style={{ fontFamily: mono, backgroundColor: context.theme.fill }}>
            {node.value}
          </Text>
        );
      case "strong":
        return (
          <Text key={index} style={styles.strong}>
            {inline(node.children, context)}
          </Text>
        );
      case "emphasis":
        return (
          <Text key={index} style={styles.emphasis}>
            {inline(node.children, context)}
          </Text>
        );
      case "strike":
        return (
          <Text key={index} style={styles.strike}>
            {inline(node.children, context)}
          </Text>
        );
      case "footnoteReference":
        return `[${node.number}]`;
      case "inlineComponent":
        return (
          <Text key={index}>{inline(node.children, context)}</Text>
        );
      // A remote image is never fetched: it would tell its server that the note was read.
      case "image":
        return link(index, node.src, `[이미지: ${node.alt || node.src}]`, context);
      case "link":
        return link(index, node.href, inline(node.children, context), context);
    }
  });
}

function link(key: number, href: string, children: React.ReactNode, context: Context) {
  const target = linkTarget(href, context.origin);
  if (target.type === "none") return <Text key={key}>{children}</Text>;
  return (
    <Text
      key={key}
      accessibilityRole="link"
      style={{ color: context.theme.accent }}
      onPress={() => (target.type === "note" ? context.openNote(target.id) : openExternal(target.url))}
    >
      {children}
    </Text>
  );
}

const marker = (item: ListItemNode, ordered: boolean, number: number) => {
  if (item.checked !== undefined) return item.checked ? "☑︎" : "☐";
  return ordered ? `${number}.` : "•";
};

/** Shares the width between the columns, and scrolls sideways once they would get too narrow to read. */
function Table({ node, context }: { node: Extract<BlockNode, { type: "table" }>; context: Context }) {
  const [available, setAvailable] = useState(0);
  const width = Math.max(MIN_COLUMN, Math.floor((available - 2 * StyleSheet.hairlineWidth) / node.header.length));
  return (
    <ScrollView horizontal onLayout={(event) => setAvailable(event.nativeEvent.layout.width)}>
      <View style={[styles.table, { borderColor: context.theme.separator }]}>
        {[node.header, ...node.rows].map((cells, row) => (
          <View key={row} style={[styles.tableRow, row > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: context.theme.separator }]}>
            {cells.map((cell, column) => (
              <Txt key={column} variant="callout" selectable style={[styles.cell, { width }, row === 0 && styles.strong, { textAlign: node.align[column] ?? "left" }]}>
                {inline(cell.children, context)}
              </Txt>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function block(node: BlockNode, key: number, context: Context): React.ReactNode {
  const { theme } = context;
  switch (node.type) {
    case "heading":
      return (
        <Txt key={key} variant={node.depth <= 2 ? "title" : "headline"} accessibilityRole="header" selectable style={styles.heading}>
          {inline(node.children, context)}
        </Txt>
      );
    case "paragraph":
      return (
        <Txt key={key} selectable>
          {inline(node.children, context)}
        </Txt>
      );
    case "code":
      return (
        <ScrollView key={key} horizontal style={[styles.code, { backgroundColor: theme.fill }]} contentContainerStyle={styles.codeContent}>
          <Txt variant="callout" selectable style={{ fontFamily: mono }}>
            {node.value}
          </Txt>
        </ScrollView>
      );
    case "list":
      return (
        <View key={key} style={styles.list}>
          {node.items.map((item, index) => (
            <View key={index} style={styles.item}>
              <Txt tone="secondary" style={styles.marker}>
                {marker(item, node.ordered, (node.start ?? 1) + index)}
              </Txt>
              <View style={styles.itemBody}>{item.children.map((child, i) => block(child, i, context))}</View>
            </View>
          ))}
        </View>
      );
    case "blockquote":
      return (
        <View key={key} style={[styles.quote, { borderLeftColor: theme.separator }]}>
          {node.children.map((child, i) => block(child, i, context))}
        </View>
      );
    case "table":
      return <Table key={key} node={node} context={context} />;
    case "footnotes":
      return (
        <View key={key} style={styles.list}>
          {node.items.map((item) => (
            <View key={item.id} style={styles.item}>
              <Txt variant="footnote" tone="secondary" style={styles.marker}>
                {item.number}.
              </Txt>
              <View style={styles.itemBody}>{item.children.map((child, i) => block(child, i, context))}</View>
            </View>
          ))}
        </View>
      );
    case "thematicBreak":
      return <View key={key} style={[styles.rule, { backgroundColor: theme.separator }]} />;
    case "html":
      return (
        <Txt key={key} variant="footnote" tone="secondary" selectable>
          {node.value}
        </Txt>
      );
    case "callout":
    case "component":
      return (
        <View key={key} style={[styles.quote, { borderLeftColor: theme.accent }]}>
          {node.type === "callout" ? <Txt variant="headline">{node.title}</Txt> : null}
          {node.children.map((child, i) => block(child, i, context))}
        </View>
      );
  }
}

/** A note body, drawn with native text so it scales with Dynamic Type and can be selected. */
export function Markdown({ source, origin, openNote }: { source: string; origin: string; openNote: (id: string) => void }) {
  const theme = useTheme();
  const context = { theme, origin, openNote };
  return <View style={styles.document}>{parseMarkdown(linkCitations(source)).children.map((node, i) => block(node, i, context))}</View>;
}

const styles = StyleSheet.create({
  document: { gap: 12 },
  heading: { marginTop: 8 },
  strong: { fontWeight: "700" },
  emphasis: { fontStyle: "italic" },
  strike: { textDecorationLine: "line-through" },
  code: { borderRadius: 12 },
  codeContent: { padding: 12 },
  list: { gap: 6 },
  item: { flexDirection: "row", gap: 8 },
  marker: { minWidth: 20 },
  itemBody: { flex: 1, gap: 6 },
  quote: { borderLeftWidth: 3, paddingLeft: 12, gap: 8 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8 },
  tableRow: { flexDirection: "row" },
  cell: { paddingHorizontal: 10, paddingVertical: 8 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
});
