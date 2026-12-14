import { z } from "zod";
import { CONTAINER_KINDS } from "../../shared/enums.ts";

/** The model's description of a container that does not exist yet. Shared by natural-language filing and inbox suggestions. */
export const NewContainerShape = z.object({
  kind: z.enum(CONTAINER_KINDS).meta({
    description:
      "project: a goal with an end. area: an ongoing responsibility with no end date. resource: a topic of interest or reference material.",
  }),
  name: z.string().meta({ description: "Short name in the owner's language, at most 60 characters." }),
  description: z.string().meta({ description: "One sentence on what belongs here." }),
  outcome: z.string().meta({ description: "For a project, the finished state in one sentence. Else an empty string." }),
});
