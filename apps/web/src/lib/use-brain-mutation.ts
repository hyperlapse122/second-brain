import { useMutation, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "@/components/ui/toast";

type ToastOptions = Parameters<typeof toast.add>[0];

export function useBrainMutation<TData, TResult>(
  fn: (opts: { data: TData }) => Promise<TResult>,
  options: {
    success?: string | ((result: TResult, data: TData) => ToastOptions | null);
    errorTitle: string;
    invalidate?: readonly QueryKey[];
    onSuccess?: (result: TResult, data: TData) => void;
  },
) {
  const qc = useQueryClient();
  const call = useServerFn(fn);
  return useMutation({
    mutationFn: (data: TData) => call({ data }),
    onSuccess: (result, data) => {
      const { success } = options;
      const shown = typeof success === "function" ? success(result, data) : success ? { title: success, timeout: 2500 } : null;
      if (shown) toast.add(shown);
      options.onSuccess?.(result, data);
    },
    onError: (error) => toast.add({ title: options.errorTitle, description: error.message, type: "error" }),
    onSettled: () => Promise.all((options.invalidate ?? []).map((queryKey) => qc.invalidateQueries({ queryKey }))),
  });
}
