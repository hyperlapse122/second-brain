import { AlertDialog, Text, TextButton } from "@expo/ui/jetpack-compose";
import type { ConfirmationProps } from "./confirmation.types";
import { useTheme } from "./theme";

export function Confirmation({ prompt, onDismiss, children }: ConfirmationProps) {
  const theme = useTheme();
  return (
    <>
      {children}
      {prompt ? (
        <AlertDialog onDismissRequest={onDismiss}>
          <AlertDialog.Title><Text>{prompt.title}</Text></AlertDialog.Title>
          <AlertDialog.Text><Text>{prompt.message}</Text></AlertDialog.Text>
          <AlertDialog.DismissButton><TextButton onClick={() => onDismiss?.()}><Text>{prompt.cancelLabel}</Text></TextButton></AlertDialog.DismissButton>
          <AlertDialog.ConfirmButton>
            <TextButton onClick={() => { onDismiss?.(); prompt.confirm(); }}><Text color={theme.destructive}>{prompt.confirmLabel}</Text></TextButton>
          </AlertDialog.ConfirmButton>
        </AlertDialog>
      ) : null}
    </>
  );
}
