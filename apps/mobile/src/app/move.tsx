import { Platform } from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { containerKindLabel } from "../core/labels";
import { moveNote } from "../data/actions";
import { useContainers, useNote, useWorkspaces } from "../data/query";
import { GroupedList, type Section } from "../ui/grouped";
import { barIcons, type SymbolName } from "../ui/icons";
import { Row } from "../ui/row";
import { Failed, Loading } from "../ui/status";

interface Place {
  key: string;
  title: string;
  subtitle?: string;
  icon: SymbolName;
  workspace: string;
  container: string | null;
  current: boolean;
}

export default function Move() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const note = useNote(id).data?.note;
  const workspaces = useWorkspaces();
  const containers = useContainers(null);

  const pick = (place: Place, workspaceName: string) => {
    router.back();
    void moveNote({ id }, { workspace: place.workspace, container: place.container }, `${workspaceName} ${place.title}`);
  };

  const sections: Section<Place>[] =
    workspaces.data?.workspaces
      .filter((w) => w.status === "active")
      .map((w) => {
        const inWorkspace = containers.data?.containers.filter((c) => c.workspace === w.slug) ?? [];
        const here = note?.workspace === w.slug;
        return {
          key: w.slug,
          title: w.name,
          data: [
            { key: `${w.slug}-inbox`, title: "인박스", icon: "inbox" as const, workspace: w.slug, container: null, current: here && note?.container === null },
            ...inWorkspace.map((c) => ({
              key: c.id,
              title: c.name,
              subtitle: containerKindLabel(c.kind),
              icon: c.kind === "project" ? ("project" as const) : c.kind === "area" ? ("area" as const) : ("resource" as const),
              workspace: w.slug,
              container: c.id,
              current: here && note?.container === c.name,
            })),
          ],
        };
      }) ?? [];

  return (
    <>
      {/* Android already has a back arrow on the bar. */}
      {Platform.OS === "ios" ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon={barIcons.close} onPress={() => router.back()}>
            닫기
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      {!workspaces.data || !containers.data ? (
        containers.isError || workspaces.isError ? (
          <Failed
            error={containers.error ?? workspaces.error}
            onRetry={() => {
              void workspaces.refetch();
              void containers.refetch();
            }}
          />
        ) : (
          <Loading />
        )
      ) : (
        <GroupedList
          sections={sections}
          keyExtractor={(place) => place.key}
          renderRow={(place) => (
            <Row
              icon={place.icon}
              title={place.title}
              subtitle={place.current ? "지금 있는 곳" : place.subtitle}
              selected={place.current}
              {...(place.current ? {} : { onPress: () => pick(place, sections.find((s) => s.key === place.workspace)?.title ?? "") })}
            />
          )}
        />
      )}
    </>
  );
}
