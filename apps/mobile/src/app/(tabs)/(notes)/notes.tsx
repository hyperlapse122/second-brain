import type { ContainerList } from "@h82/brain-api";
import { router, Stack } from "expo-router";
import { containerKindLabel } from "../../../core/labels";
import { useBrief, useContainers, useFilter, useWorkspaces } from "../../../data/query";
import { GroupedList, type Section } from "../../../ui/grouped";
import { ComposeButton, ListHeader } from "../../../ui/header";
import type { SymbolName } from "../../../ui/icons";
import { useWide } from "../../../ui/layout";
import { ListDetail } from "../../../ui/list-detail";
import { Row } from "../../../ui/row";
import { StaleNotice } from "../../../ui/stale";
import { Failed, Loading } from "../../../ui/status";

interface Entry {
  id: string;
  title: string;
  icon: SymbolName;
  subtitle?: string | undefined;
  value?: string | undefined;
}

const KINDS = ["project", "area", "resource"] as const;

const open = ({ id, title }: Entry) => router.push({ pathname: "/list/[container]", params: { container: id, title } });

function Containers() {
  const filter = useFilter();
  const containers = useContainers(filter);
  const inboxCount = useBrief(filter).data?.inbox.count;
  const workspaces = useWorkspaces().data?.workspaces;
  const entry = (c: ContainerList["containers"][number]): Entry => ({
    id: c.id,
    title: c.name,
    icon: c.kind === "project" ? "project" : c.kind === "area" ? "area" : "resource",
    subtitle: filter ? undefined : workspaces?.find((w) => w.slug === c.workspace)?.name,
    value: String(c.noteCount),
  });
  const sections: Section<Entry>[] = [
    {
      key: "top",
      data: [
        { id: "inbox", title: "인박스", icon: "inbox", value: inboxCount === undefined ? undefined : String(inboxCount) },
        { id: "all", title: "모든 노트", icon: "all" },
      ],
    },
    ...KINDS.map((kind) => ({
      key: kind,
      title: containerKindLabel(kind),
      data: containers.data?.containers.filter((c) => c.kind === kind).map(entry) ?? [],
    })).filter((section) => section.data.length > 0),
  ];

  // Inbox and all notes open even before the containers arrive, so only a first load with nothing blocks the screen.
  if (!containers.data && containers.isPending) return <Loading />;
  if (!containers.data && containers.isError) return <Failed error={containers.error} onRetry={() => void containers.refetch()} />;

  return (
    <GroupedList
      sections={sections}
      keyExtractor={(row) => row.id}
      header={containers.isError ? <StaleNotice error={containers.error} /> : null}
      onRefresh={() => containers.refetch()}
      renderRow={(row) => <Row icon={row.icon} title={row.title} subtitle={row.subtitle} value={row.value} chevron onPress={() => open(row)} />}
    />
  );
}

export default function Notes() {
  const wide = useWide();
  return (
    <>
      <Stack.Screen options={{ title: "노트", headerLargeTitle: !wide }} />
      <ListHeader />
      <ListDetail>{() => <Containers />}</ListDetail>
      <ComposeButton />
    </>
  );
}
