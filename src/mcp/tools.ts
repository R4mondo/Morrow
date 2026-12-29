import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { recordedMutation, recordedRead } from './handler';
import type { McpVaultManager } from './vault';
import { highestMcpLevel } from './vault';
import { displayTitle } from '../core/model';
import { MAX_PAGE_BYTES } from '../core/vault/load';

// S1 (kimi26): every handler runs through recordedRead /
// recordedMutation (switch + reload + disclosure), and the manager
// gates material at the remote egress口径 — above-level pages are
// withheld, unlisted and unsearchable, and cannot be changed.
export function registerMcpTools(server: McpServer, vault: McpVaultManager): void {
  const fail = (what: string, error: unknown) => ({
    isError: true,
    content: [{ type: 'text' as const, text: `Error ${what}: ${toMessage(error)}` }],
  });
  const ok = (value: unknown) => ({
    content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
  });
  // summary level for a caller-named page: its own level, or L3 when
  // it cannot be resolved — the log never quotes an unproven title
  const namedLevel = (identifier: string) => {
    const page = vault.resolvePage(identifier);
    return page ? vault.levelOf(page) : ('L3' as const);
  };

  // 1. list_pages
  server.registerTool(
    'list_pages',
    {
      title: 'List Pages',
      description:
        'List the pages inside a page, or the top level of the vault when no parent is given, with IDs, titles, kinds, and subpage counts. Pages classified above the level MCP may disclose are not listed.',
      inputSchema: {
        parent: z
          .string()
          .optional()
          .describe('ID or title of the parent page. Leave empty for the root level.'),
      },
    },
    async ({ parent }) => {
      try {
        return ok(
          await recordedRead(vault, 'mcp.list_pages', () => {
            const pages = vault.listPages(parent);
            const results = pages.map((p) => ({
              id: p.id,
              title: displayTitle(p),
              kind: p.kind,
              favorite: p.favorite,
              tags: p.tags,
              // visible subpages only: a hidden-child count is a leak
              subpagesCount: vault.listPages(p.id).length,
              dailyDate: p.dailyDate ?? undefined,
            }));
            return {
              value: results,
              level: highestMcpLevel(pages.map((p) => vault.levelOf(p))),
              full: `MCP list_pages: ${results.map((r) => `"${r.title}"`).join(', ') || '(none)'}`,
              withheld: `MCP list_pages: ${results.length} pages (titles withheld)`,
            };
          }),
        );
      } catch (error) {
        return fail('listing pages', error);
      }
    },
  );

  // 2. read_page
  server.registerTool(
    'read_page',
    {
      title: 'Read Page',
      description:
        'Read a page: its title, vault file path, tags, properties, and full content as Markdown. Pages classified above the level MCP may disclose are withheld.',
      inputSchema: {
        page: z.string().describe('ID or title of the page to read.'),
      },
    },
    async ({ page }) => {
      try {
        return ok(
          await recordedRead(vault, 'mcp.read_page', () => {
            const { page: meta, markdown, path: filePath } = vault.readPage(page);
            return {
              value: {
                id: meta.id,
                title: displayTitle(meta),
                kind: meta.kind,
                path: filePath,
                tags: meta.tags,
                properties: meta.properties,
                extra: meta.extra,
                dailyDate: meta.dailyDate,
                content: markdown,
              },
              level: vault.levelOf(meta),
              full: `MCP read_page: "${displayTitle(meta)}"`,
              withheld: 'MCP read_page: a page (title withheld)',
            };
          }),
        );
      } catch (error) {
        return fail('reading page', error);
      }
    },
  );

  // 3. search_pages
  server.registerTool(
    'search_pages',
    {
      title: 'Search Pages',
      description:
        'Search the text and titles of every page MCP may disclose. Supports "exact phrases", -word to exclude, and #tag to filter by tag. Returns matching pages with snippet previews.',
      inputSchema: {
        query: z.string().describe('Search query text or terms.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Maximum number of results to return (default: 20).'),
      },
    },
    async ({ query, limit }) => {
      try {
        return ok(
          await recordedRead(vault, 'mcp.search_pages', () => {
            const results = vault.searchPages(query, limit ?? 20);
            const mapped = results.map((r) => ({
              id: r.page.id,
              title: displayTitle(r.page),
              score: r.score,
              titleMatch: r.titleMatch,
              path: r.path,
              snippets: r.snippets.map((s) => `${s.before}[${s.match}]${s.after}`),
            }));
            return {
              value: mapped,
              // the query itself may quote above-level wording
              level: highestMcpLevel([
                vault.carrierLevel(query),
                ...results.map((r) => vault.levelOf(r.page)),
              ]),
              full: `MCP search_pages: "${query}" -> ${mapped.map((r) => `"${r.title}"`).join(', ') || '(none)'}`,
              withheld: `MCP search_pages: ${mapped.length} results (query and titles withheld)`,
            };
          }),
        );
      } catch (error) {
        return fail('searching pages', error);
      }
    },
  );

  // 4. create_page
  server.registerTool(
    'create_page',
    {
      title: 'Create Page',
      description:
        'Create a new page in the vault with a title, optional Markdown content, optional parent page, and optional tags.',
      inputSchema: {
        title: z.string().describe('Title of the new page.'),
        content: z
          .string()
          .max(MAX_PAGE_BYTES)
          .optional()
          .describe('Initial Markdown content of the page.'),
        parent: z
          .string()
          .optional()
          .describe('ID or title of the parent page. If omitted, created at vault root.'),
        tags: z
          .array(z.string().max(100))
          .optional()
          .describe('List of tags to assign to the page.'),
      },
    },
    async ({ title, content, parent, tags }) => {
      try {
        const created = await recordedMutation(
          vault,
          'mcp.create_page',
          () => ({
            level: highestMcpLevel([vault.carrierLevel(title), parent ? namedLevel(parent) : 'L1']),
            full: `MCP create_page: "${title}"${parent ? ` inside "${parent}"` : ''} (intent)`,
            withheld: 'MCP create_page: a page (title withheld, intent)',
          }),
          () => vault.createPage({ title, content, parent, tags }),
          (value) => ({
            level: highestMcpLevel([vault.carrierLevel(title), parent ? namedLevel(parent) : 'L1']),
            full: `MCP create_page: "${displayTitle(value.page)}" created at ${value.path}`,
            withheld: 'MCP create_page: a page created (title withheld)',
          }),
        );
        return ok({
          message: `Page "${displayTitle(created.page)}" created successfully.`,
          id: created.page.id,
          title: displayTitle(created.page),
          path: created.path,
        });
      } catch (error) {
        return fail('creating page', error);
      }
    },
  );

  // 5. edit_page
  server.registerTool(
    'edit_page',
    {
      title: 'Edit Page',
      description: 'Replace the full Markdown content of an existing page in the vault.',
      inputSchema: {
        page: z.string().describe('ID or title of the page to edit.'),
        content: z.string().max(MAX_PAGE_BYTES).describe('New Markdown content to set.'),
      },
    },
    async ({ page, content }) => {
      try {
        const edited = await recordedMutation(
          vault,
          'mcp.edit_page',
          () => ({
            level: namedLevel(page),
            full: `MCP edit_page: "${page}" (intent)`,
            withheld: 'MCP edit_page: a page (title withheld, intent)',
          }),
          () => vault.editPage({ page, content }),
          (value) => ({
            level: vault.levelOf(value.page),
            full: `MCP edit_page: "${displayTitle(value.page)}" updated`,
            withheld: 'MCP edit_page: a page updated (title withheld)',
          }),
        );
        return ok({
          message: `Page "${displayTitle(edited.page)}" updated successfully.`,
          id: edited.page.id,
          title: displayTitle(edited.page),
          path: edited.path,
        });
      } catch (error) {
        return fail('editing page', error);
      }
    },
  );

  // 6. append_to_page
  server.registerTool(
    'append_to_page',
    {
      title: 'Append to Page',
      description: 'Append Markdown content to the end of an existing page in the vault.',
      inputSchema: {
        page: z.string().describe('ID or title of the page to append to.'),
        content: z.string().max(MAX_PAGE_BYTES).describe('Markdown content to append.'),
      },
    },
    async ({ page, content }) => {
      try {
        const updated = await recordedMutation(
          vault,
          'mcp.append_to_page',
          () => ({
            level: namedLevel(page),
            full: `MCP append_to_page: "${page}" (intent)`,
            withheld: 'MCP append_to_page: a page (title withheld, intent)',
          }),
          () => vault.appendToPage({ page, content }),
          (value) => ({
            level: vault.levelOf(value.page),
            full: `MCP append_to_page: "${displayTitle(value.page)}" appended`,
            withheld: 'MCP append_to_page: a page appended (title withheld)',
          }),
        );
        return ok({
          message: `Content appended to "${displayTitle(updated.page)}" successfully.`,
          id: updated.page.id,
          title: displayTitle(updated.page),
          path: updated.path,
        });
      } catch (error) {
        return fail('appending to page', error);
      }
    },
  );

  // 7. trash_page
  server.registerTool(
    'trash_page',
    {
      title: 'Trash Page',
      description: 'Move a page (and its subpages) to the vault trash (.trash folder).',
      inputSchema: {
        page: z.string().describe('ID or title of the page to move to trash.'),
      },
    },
    async ({ page }) => {
      try {
        const trashed = await recordedMutation(
          vault,
          'mcp.trash_page',
          () => ({
            level: namedLevel(page),
            full: `MCP trash_page: "${page}" (intent)`,
            withheld: 'MCP trash_page: a page (title withheld, intent)',
          }),
          () => vault.trashPage(page),
          (value) => ({
            level: vault.levelOf(value),
            full: `MCP trash_page: "${displayTitle(value)}" moved to trash`,
            withheld: 'MCP trash_page: a page moved to trash (title withheld)',
          }),
        );
        return ok({
          message: `Page "${displayTitle(trashed)}" moved to trash.`,
          id: trashed.id,
          title: displayTitle(trashed),
          trashedAt: trashed.trashedAt,
        });
      } catch (error) {
        return fail('trashing page', error);
      }
    },
  );

  // 8. todays_note
  server.registerTool(
    'todays_note',
    {
      title: "Today's Note",
      description:
        "Get or create today's daily journal note. Creates Journal folder and daily note if they do not exist yet.",
      inputSchema: {},
    },
    async () => {
      try {
        const note = await recordedMutation(
          vault,
          'mcp.todays_note',
          () => ({
            level: 'L1' as const,
            full: "MCP todays_note (intent)",
            withheld: "MCP todays_note (intent, details withheld)",
          }),
          () => vault.todaysNote(),
          (value) => ({
            level: vault.levelOf(value.page),
            full: `MCP todays_note: "${displayTitle(value.page)}"`,
            withheld: 'MCP todays_note: a daily note (title withheld)',
          }),
        );
        return ok({
          id: note.page.id,
          title: displayTitle(note.page),
          dailyDate: note.page.dailyDate,
          path: note.path,
          content: note.markdown,
        });
      } catch (error) {
        return fail("accessing today's note", error);
      }
    },
  );

  // 9. list_tags
  server.registerTool(
    'list_tags',
    {
      title: 'List Tags',
      description:
        'List all tags used across the pages MCP may disclose, with the count and IDs of pages tagged with each.',
      inputSchema: {},
    },
    async () => {
      try {
        return ok(
          await recordedRead(vault, 'mcp.list_tags', () => {
            const tags = vault.listTags();
            const mapped = tags.map((t) => ({
              tag: t.tag,
              count: t.pages.length,
              pages: t.pages,
            }));
            const level = highestMcpLevel(
              tags.flatMap((t) =>
                t.pages.map((id) => {
                  const page = vault.getState().pages[id];
                  return page ? vault.levelOf(page) : ('L3' as const);
                }),
              ),
            );
            return {
              value: mapped,
              level,
              full: `MCP list_tags: ${mapped.map((t) => `#${t.tag}`).join(', ') || '(none)'}`,
              withheld: `MCP list_tags: ${mapped.length} tags (names withheld)`,
            };
          }),
        );
      } catch (error) {
        return fail('listing tags', error);
      }
    },
  );

  // 10. get_graph
  server.registerTool(
    'get_graph',
    {
      title: 'Get Graph Topology',
      description:
        'Retrieve the note graph topology showing nodes (pages/tags) and links between the notes MCP may disclose.',
      inputSchema: {
        tags: z.boolean().optional().describe('Include tag nodes in the graph (default: false).'),
        hierarchy: z
          .boolean()
          .optional()
          .describe('Include parent-child folder hierarchy links (default: false).'),
        orphans: z
          .boolean()
          .optional()
          .describe('Include orphan pages with no links (default: true).'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(5)
          .optional()
          .describe('Graph traversal depth (default: 1).'),
      },
    },
    async ({ tags, hierarchy, orphans, depth }) => {
      try {
        return ok(
          await recordedRead(vault, 'mcp.get_graph', () => {
            const graph = vault.getGraph({
              tags: tags ?? false,
              hierarchy: hierarchy ?? false,
              orphans: orphans ?? true,
              depth: depth ?? 1,
            });
            const level = highestMcpLevel(
              graph.nodes
                .filter((node) => node.pageId)
                .map((node) => {
                  const page = vault.getState().pages[node.pageId!];
                  return page ? vault.levelOf(page) : ('L3' as const);
                }),
            );
            return {
              value: graph,
              level,
              full: `MCP get_graph: ${graph.nodes.length} nodes, ${graph.links.length} links`,
              withheld: `MCP get_graph: ${graph.nodes.length} nodes, ${graph.links.length} links (titles withheld)`,
            };
          }),
        );
      } catch (error) {
        return fail('building graph', error);
      }
    },
  );
}

function toMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
