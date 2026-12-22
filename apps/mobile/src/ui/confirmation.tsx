import { Alert, Button, Text } from "@expo/ui/swift-ui";
import type { ConfirmationProps } from "./confirmation.types";

export function Confirmation({ prompt, onDismiss, children }: ConfirmationProps) {
  return (
    <Alert title={prompt?.title ?? ""} isPresented={!!prompt} onIsPresentedChange={(shown) => { if (!shown) onDismiss?.(); }}>
      <Alert.Trigger>{children}</Alert.Trigger>
      {prompt ? (
        <>
          <Alert.Message><Text>{prompt.message}</Text></Alert.Message>
          <Alert.Actions>
            <Button label={prompt.cancelLabel} role="cancel" onPress={onDismiss} />
            <Button label={prompt.confirmLabel} role="destructive" onPress={() => { onDismiss?.(); prompt.confirm(); }} />
          </Alert.Actions>
        </>
      ) : null}
    </Alert>
  );
}
