import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Variables } from '@modelcontextprotocol/sdk/shared/uriTemplate.js';
import { recordedMutation, recordedRead } from './handler';
import type { McpVaultManager } from './vault';
import { highestMcpLevel } from './vault';
import { displayTitle } from '../core/model';

// S1 (kimi26): resources enumerate only visible pages, reload
// before answering, and disclosure-log every read — the completion
// callback included, which previously answered with no switch
// check at all.
export function registerMcpResources(server: McpServer, vault: McpVaultManager): void {
  // 1. Vault Overview
  server.registerResource(
    'Morrow Vault Overview',
    'morrow://vault',
    {
      description: 'Summary metadata of the currently opened Morrow vault',
      mimeType: 'application/json',
    },
    async (uri: URL) =>
      recordedRead(vault, 'mcp.resource.vault', () => {
        // counts over visible pages only: a total including hidden
        // pages leaks how much material is being withheld
        const pages = vault.visiblePages();
        const tags = vault.listTags();
        const summary = {
          totalPages: pages.length,
          totalTags: tags.length,
          kinds: {
            pages: pages.filter((p) => p.kind === 'page').length,
            journal: pages.filter((p) => p.kind === 'journal').length,
            databases: pages.filter((p) => p.kind === 'database').length,
            canvases: pages.filter((p) => p.kind === 'canvas').length,
          },
        };
        return {
          value: {
            contents: [
              {
                uri: uri.href,
                mimeType: 'application/json',
                text: JSON.stringify(summary, null, 2),
              },
            ],
          },
          level: highestMcpLevel(pages.map((p) => vault.levelOf(p))),
          full: `MCP resource morrow://vault: ${pages.length} pages, ${tags.length} tags`,
          withheld: `MCP resource morrow://vault: ${pages.length} pages (details withheld)`,
        };
      }),
  );

  // 2. Note by ID Resource Template
  server.registerResource(
    'Morrow Page Content',
    new ResourceTemplate('morrow://pages/{id}', {
      list: async () =>
        recordedRead(vault, 'mcp.resource.pages', () => {
          const pages = vault.visiblePages();
          return {
            value: {
              resources: pages.map((p) => ({
                uri: `morrow://pages/${p.id}`,
                name: displayTitle(p),
                description: `Morrow page: ${displayTitle(p)} (${p.kind})`,
                mimeType: 'text/markdown',
              })),
            },
            level: highestMcpLevel(pages.map((p) => vault.levelOf(p))),
            full: `MCP resource list: ${pages.map((p) => `"${displayTitle(p)}"`).join(', ') || '(none)'}`,
            withheld: `MCP resource list: ${pages.length} pages (titles withheld)`,
          };
        }),
      complete: {
        id: async (value: string) =>
          recordedRead(vault, 'mcp.resource.complete', () => {
            const lower = value.toLowerCase();
            const pages = vault
              .visiblePages()
              .filter(
                (p) =>
                  p.id.toLowerCase().startsWith(lower) ||
                  displayTitle(p).toLowerCase().startsWith(lower),
              );
            return {
              value: pages.map((p) => p.id),
              level: highestMcpLevel([
                vault.carrierLevel(value),
                ...pages.map((p) => vault.levelOf(p)),
              ]),
              full: `MCP resource complete: "${value}" -> ${pages.length} pages`,
              withheld: `MCP resource complete: ${pages.length} pages (prefix withheld)`,
            };
          }),
      },
    }),
    {
      description: 'Markdown content of a specific page in the Morrow vault',
      mimeType: 'text/markdown',
    },
    async (uri: URL, variables: Variables) =>
      recordedRead(vault, 'mcp.resource.page', () => {
        const idRaw = variables.id;
        const pageId = Array.isArray(idRaw) ? idRaw[0] : idRaw;
        if (!pageId) {
          throw new Error('Page ID is required in URI.');
        }
        const read = vault.readPage(pageId);
        return {
          value: {
            contents: [
              {
                uri: uri.href,
                mimeType: 'text/markdown',
                text: read.markdown,
              },
            ],
          },
          level: vault.levelOf(read.page),
          full: `MCP resource page: "${displayTitle(read.page)}"`,
          withheld: 'MCP resource page: a page (title withheld)',
        };
      }),
  );

  // 3. Today's note
  server.registerResource(
    "Today's Daily Note",
    'morrow://daily/today',
    {
      description: "Direct access to today's journal note",
      mimeType: 'text/markdown',
    },
    async (uri: URL) => {
      const note = await recordedMutation(
        vault,
        'mcp.resource.daily',
        () => ({
          level: 'L1' as const,
          full: 'MCP resource morrow://daily/today (intent)',
          withheld: 'MCP resource morrow://daily/today (intent, details withheld)',
        }),
        () => vault.todaysNote(),
        (value) => ({
          level: vault.levelOf(value.page),
          full: `MCP resource morrow://daily/today: "${displayTitle(value.page)}"`,
          withheld: 'MCP resource morrow://daily/today: a daily note (title withheld)',
        }),
      );
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: note.markdown,
          },
        ],
      };
    },
  );

  // 4. Tags summary
  server.registerResource(
    'Morrow Tags Summary',
    'morrow://tags',
    {
      description: 'List of all tags in the vault and their associated pages',
      mimeType: 'application/json',
    },
    async (uri: URL) =>
      recordedRead(vault, 'mcp.resource.tags', () => {
        const tags = vault.listTags();
        return {
          value: {
            contents: [
              {
                uri: uri.href,
                mimeType: 'application/json',
                text: JSON.stringify(tags, null, 2),
              },
            ],
          },
          level: highestMcpLevel(
            tags.flatMap((t) =>
              t.pages.map((id) => {
                const page = vault.getState().pages[id];
                return page ? vault.levelOf(page) : ('L3' as const);
              }),
            ),
          ),
          full: `MCP resource morrow://tags: ${tags.map((t) => `#${t.tag}`).join(', ') || '(none)'}`,
          withheld: `MCP resource morrow://tags: ${tags.length} tags (names withheld)`,
        };
      }),
  );
}
