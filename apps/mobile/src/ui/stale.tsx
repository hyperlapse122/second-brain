import { StyleSheet } from "react-native";
import { toApiError } from "../core/api-error";
import { usePaneInsets } from "./insets";
import { Txt } from "./text";

export const staleMessage = (error: unknown) => toApiError(error).status === null
  ? "서버에 연결할 수 없어, 저장해 둔 내용을 보여 드려요."
  : "새로 불러오지 못했어요. 저장해 둔 내용을 보여 드려요.";

/** Above content read earlier, when reading it again failed. */
export function StaleNotice({ error }: { error: unknown }) {
  const insets = usePaneInsets();
  return (
    <Txt variant="footnote" tone="secondary" style={[styles.notice, { marginLeft: insets.left + 32, marginRight: insets.right + 32 }]}>
      {staleMessage(error)}
    </Txt>
  );
}

const styles = StyleSheet.create({ notice: { marginTop: 8 } });
