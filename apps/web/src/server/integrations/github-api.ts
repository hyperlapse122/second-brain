import { z } from "zod";
import { GITHUB_NAME, type GithubTokens } from "./github-auth.ts";
import { bearerCall, USER_AGENT } from "./oauth.ts";

const GRAPHQL = "https://api.github.com/graphql";
/** Items one search page reads, each with its comments and reviews. */
export const PAGE_SIZE = 25;

/** The two searches a row reads. GitHub has one index for issues and pull requests, and another for discussions. */
export const STREAMS = ["issues", "discussions"] as const;
export type Stream = (typeof STREAMS)[number];
/** Only the advanced issue search understands `OR` and parentheses. */
const SEARCH_TYPE: Record<Stream, string> = { issues: "ISSUE_ADVANCED", discussions: "DISCUSSION" };

const actorSchema = z.object({ __typename: z.string(), login: z.string() }).nullable();
export type Actor = z.infer<typeof actorSchema>;

/** One thing said about an item: a comment, an answer, a review, or a line comment of a review. */
export interface Remark {
  author: Actor;
  at: string;
  /** What kind of remark it is, when it is more than a comment: `APPROVED`, `src/a.ts`. */
  about: string | null;
  body: string;
}

export interface GithubItem {
  id: string;
  kind: "issue" | "pull" | "discussion";
  number: number;
  title: string;
  url: string;
  body: string;
  createdAt: string;
  author: Actor;
  repo: { id: string; nameWithOwner: string };
  state: string;
  labels: string[];
  assignees: string[];
  /** Oldest first. */
  remarks: Remark[];
}

const nodes = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node.nullable()).nullable() }).nullish().transform((list) => (list?.nodes ?? []).filter((n) => n !== null) as z.output<T>[]);

const commentSchema = z.object({ author: actorSchema, createdAt: z.string(), body: z.string() });
const common = {
  id: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  body: z.string(),
  createdAt: z.string(),
  author: actorSchema,
  repository: z.object({ id: z.string(), nameWithOwner: z.string() }),
  labels: nodes(z.object({ name: z.string() })),
};
const assignees = nodes(z.object({ login: z.string() }));

const nodeSchema = z.discriminatedUnion("__typename", [
  z.object({ __typename: z.literal("Issue"), ...common, assignees, issueState: z.string(), issueReason: z.string().nullable(), comments: nodes(commentSchema) }),
  z.object({
    __typename: z.literal("PullRequest"),
    ...common,
    assignees,
    pullState: z.string(),
    isDraft: z.boolean(),
    reviewDecision: z.string().nullable(),
    comments: nodes(commentSchema),
    reviews: nodes(commentSchema.extend({ reviewState: z.string(), comments: nodes(commentSchema.extend({ path: z.string() })) })),
  }),
  z.object({
    __typename: z.literal("Discussion"),
    ...common,
    closed: z.boolean(),
    isAnswered: z.boolean().nullable(),
    category: z.object({ name: z.string() }),
    comments: nodes(commentSchema.extend({ isAnswer: z.boolean(), replies: nodes(commentSchema) })),
  }),
]);
type Node = z.output<typeof nodeSchema>;

const ITEM = `__typename id number title url body createdAt author{__typename login} repository{id nameWithOwner} labels(first:20){nodes{name}}`;
const COMMENT = `author{__typename login} createdAt body`;
const FIELDS = `__typename
      ...on Issue{${ITEM} assignees(first:10){nodes{login}} issueState:state issueReason:stateReason comments(last:30){nodes{${COMMENT}}}}
      ...on PullRequest{${ITEM} assignees(first:10){nodes{login}} pullState:state isDraft reviewDecision comments(last:30){nodes{${COMMENT}}}
        reviews(last:20){nodes{${COMMENT} reviewState:state comments(first:10){nodes{${COMMENT} path}}}}}
      ...on Discussion{${ITEM} closed isAnswered category{name} comments(last:30){nodes{${COMMENT} isAnswer replies(last:10){nodes{${COMMENT}}}}}}`;
const SEARCH = `query($query:String!,$type:SearchType!,$first:Int!,$after:String){
  search(query:$query,type:$type,first:$first,after:$after){issueCount discussionCount pageInfo{hasNextPage endCursor} nodes{${FIELDS}}}
}`;
const searchSchema = z.object({
  search: z.object({ issueCount: z.number(), discussionCount: z.number(), pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(nodeSchema.nullable()) }),
});

const LOOKUP = `query($items:[ID!]!,$repos:[ID!]!){items:nodes(ids:$items){${FIELDS}} repos:nodes(ids:$repos){id ...on Repository{nameWithOwner}}}`;
const lookupSchema = z.object({ items: z.array(nodeSchema.nullable()), repos: z.array(z.object({ id: z.string(), nameWithOwner: z.string() }).nullable()) });
const repositoryCountSchema = z.object({ total_count: z.number() });
const accountSchema = z.object({ login: z.string(), type: z.string().optional() });
const installationSchema = z.object({
  id: z.number(),
  updated_at: z.string(),
  suspended_at: z.string().nullish(),
  repository_selection: z.string(),
  app_slug: z.string().optional(),
  // An enterprise account has no login, and is no owner of repositories.
  account: accountSchema.nullish().catch(null),
});
export type Installation = z.infer<typeof installationSchema>;
const installationsSchema = z.object({ installations: z.array(installationSchema) });
const organizationsSchema = z.array(accountSchema);
const REST_PAGE_SIZE = 100;

const remark = (comment: z.infer<typeof commentSchema>, about: string | null = null): Remark => ({ author: comment.author, at: comment.createdAt, about, body: comment.body });

/** The type-specific half of an item: its state in words, and everything said about it. */
function detailsOf(node: Node): Pick<GithubItem, "kind" | "state" | "assignees" | "remarks"> {
  switch (node.__typename) {
    case "Issue":
      return { kind: "issue", state: [node.issueState, node.issueReason].filter(Boolean).join(" · "), assignees: node.assignees.map((a) => a.login), remarks: node.comments.map((c) => remark(c)) };
    case "PullRequest":
      return {
        kind: "pull",
        state: [node.pullState, node.isDraft && "DRAFT", node.reviewDecision].filter(Boolean).join(" · "),
        assignees: node.assignees.map((a) => a.login),
        remarks: [...node.comments.map((c) => remark(c)), ...node.reviews.flatMap((r) => [remark(r, r.reviewState), ...r.comments.map((c) => remark(c, c.path))])],
      };
    case "Discussion":
      return {
        kind: "discussion",
        state: [node.closed ? "CLOSED" : "OPEN", node.isAnswered && "ANSWERED", node.category.name].filter(Boolean).join(" · "),
        assignees: [],
        remarks: node.comments.flatMap((c) => [remark(c, c.isAnswer ? "ANSWER" : null), ...c.replies.map((r) => remark(r))]),
      };
  }
}

function itemOf(node: Node): GithubItem {
  const { id, number, title, url, body, createdAt, author, repository, labels } = node;
  const details = detailsOf(node);
  return { id, number, title, url, body, createdAt, author, repo: repository, labels: labels.map((l) => l.name), ...details, remarks: details.remarks.sort((a, b) => a.at.localeCompare(b.at)) };
}

const envelopeSchema = z.object({ data: z.unknown().optional(), message: z.string().optional(), errors: z.array(z.object({ type: z.string().optional(), message: z.string(), path: z.array(z.union([z.string(), z.number()])).default([]) })).default([]) });

/** The errors that say one node is out of reach, which GitHub reports next to usable data. Any other means the answer is incomplete. */
const NODE_ERRORS = new Set(["NOT_FOUND", "FORBIDDEN"]);

export interface SearchPage {
  items: GithubItem[];
  /** Of the whole search, not this page. */
  count: number;
  hasNextPage: boolean;
  endCursor: string | null;
}

/** What a lookup by id says about an item. `hidden` is one GitHub has but refuses to show; `missing` is one it does not find. */
export type Lookup = GithubItem | "hidden" | "missing";

/** GitHub answered, and said no. */
export class GithubRefusal extends Error {
  constructor(
    readonly status: number,
    reason: string,
    /** Whether it said no only for now, because of too many requests. */
    readonly rateLimited: boolean,
  ) {
    super(`GitHub answered ${status}: ${reason}`);
  }
}

/** GitHub answers 403 for a rate limit too; a secondary limit may name itself only in the message. */
const isRateLimit = ({ headers }: Response, reason: string) => headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after") || /rate limit/i.test(reason);

/** One signed-in GitHub session. */
export class GithubClient {
  constructor(private readonly tokens: Pick<GithubTokens, "access">) {}

  private call(url: string, init: RequestInit): Promise<Response> {
    return bearerCall((force) => this.tokens.access(force), url, { ...init, headers: { ...init.headers, "user-agent": USER_AGENT } }, {
      fail: async (refused) => {
        const reason = envelopeSchema.safeParse(await refused.json().catch(() => null)).data?.message ?? "no reason given";
        return new GithubRefusal(refused.status, reason, isRateLimit(refused, reason));
      },
      provider: GITHUB_NAME,
    });
  }

  private async rest(path: string): Promise<unknown> {
    return (await this.call(`https://api.github.com/${path}`, {})).json();
  }

  private async allPages<T>(path: string, itemsOf: (body: unknown) => T[]): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const items = itemsOf(await this.rest(`${path}?per_page=${REST_PAGE_SIZE}&page=${page}`));
      all.push(...items);
      if (items.length < REST_PAGE_SIZE) return all;
    }
  }

  /** Every installation of the app that the signed-in account can reach. */
  installationList(): Promise<Installation[]> {
    return this.allPages("user/installations", (body) => installationsSchema.parse(body).installations);
  }

  /** The logins of the organizations the signed-in account belongs to, as far as GitHub tells this app. */
  async organizations(): Promise<string[]> {
    return (await this.allPages("user/orgs", (body) => organizationsSchema.parse(body))).map((org) => org.login);
  }

  private async query<T>(query: string, variables: Record<string, unknown>, schema: z.ZodType<T>) {
    const response = await this.call(GRAPHQL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, variables }) });
    const { data, errors } = envelopeSchema.parse(await response.json());
    const fatal = errors.find((error) => !NODE_ERRORS.has(error.type ?? ""));
    if (fatal) throw new Error(`GitHub refused the query: ${fatal.message}`);
    return { data: schema.parse(data), errors };
  }

  /** One page of a search, each item with its latest comments and reviews. An item the sign-in may not read is left out. */
  async search(stream: Stream, query: string, after?: string): Promise<SearchPage> {
    const { search } = (await this.query(SEARCH, { query, type: SEARCH_TYPE[stream], first: PAGE_SIZE, after: after ?? null }, searchSchema)).data;
    return { items: search.nodes.filter((node) => node !== null).map(itemOf), count: search.issueCount + search.discussionCount, ...search.pageInfo };
  }

  /** These items as GitHub has them now, in the order asked for, and the name of each repository the sign-in can see, by id. */
  async lookup(ids: { items: string[]; repos: string[] }): Promise<{ items: Lookup[]; repos: Map<string, string> }> {
    const { data, errors } = await this.query(LOOKUP, ids, lookupSchema);
    const hidden = new Set(errors.flatMap((error) => (error.type === "FORBIDDEN" && error.path[0] === "items" ? [error.path[1]] : [])));
    return { items: data.items.map((node, i) => (node ? itemOf(node) : hidden.has(i) ? "hidden" : "missing")), repos: new Map(data.repos.flatMap((repo) => (repo ? [[repo.id, repo.nameWithOwner]] : []))) };
  }

  /** Where the app is installed, as text that changes when an installation is added, removed, edited, or suspended, or sees more or fewer repositories. */
  async installations(): Promise<string> {
    const seen = (await this.installationList()).map(async (i) => {
      const repos = i.repository_selection === "selected" ? repositoryCountSchema.parse(await this.rest(`user/installations/${i.id}/repositories?per_page=1`)).total_count : "all";
      return `${i.id}@${i.updated_at}:${repos}${i.suspended_at ? ":suspended" : ""}`;
    });
    return (await Promise.all(seen)).sort().join(" ");
  }
}
