import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { DisclosureRecordError, recordedMutation, recordedRead } from './handler';
import type { McpVaultManager } from './vault';
import { highestMcpLevel } from './vault';
import { displayTitle } from '../core/model';

// S1 (kimi26): prompts assemble vault material for the caller, so
// they reload, gate and disclosure-log like tools — link-assistant
// previously listed every live title, and format-note answered with
// no switch check at all.
export function registerMcpPrompts(server: McpServer, vault: McpVaultManager): void {
  // 1. daily-standup
  server.registerPrompt(
    'daily-standup',
    {
      title: 'Daily Standup Summary',
      description:
        "Synthesizes today's daily note and recent activities into a concise engineering standup report (Done, Doing, Blockers).",
    },
    async () => {
      let todayNoteContent = '(No daily note created yet today)';
      try {
        const today = await recordedMutation(
          vault,
          'mcp.prompt.daily-standup',
          () => ({
            level: 'L1' as const,
            full: 'MCP prompt daily-standup (intent)',
            withheld: 'MCP prompt daily-standup (intent, details withheld)',
          }),
          () => vault.todaysNote(),
          (value) => ({
            level: vault.levelOf(value.page),
            full: `MCP prompt daily-standup: "${displayTitle(value.page)}"`,
            withheld: 'MCP prompt daily-standup: a daily note (title withheld)',
          }),
        );
        todayNoteContent = today.markdown;
      } catch (error) {
        // patrol 1152 P2: a broken disclosure log is not "no note" —
        // swallowing it answered with the generic prompt unrecorded
        if (error instanceof DisclosureRecordError) throw error;
        // withheld, locked or absent: the generic placeholder only
      }
      return {
        messages: [
          {
            role: 'user' as const,
            content: {
              type: 'text' as const,
              text: `Please review my today's note from my Morrow vault and produce a concise 3-part engineering standup summary:
1. **Done**: Accomplished tasks or finished items.
2. **Doing**: Current priorities or in-progress work.
3. **Blockers**: Any open questions, blockers, or items needing attention.

Here is my today's daily note:
\`\`\`markdown
${todayNoteContent}
\`\`\``,
            },
          },
        ],
      };
    },
  );

  // 2. synthesize-topic
  server.registerPrompt(
    'synthesize-topic',
    {
      title: 'Synthesize Topic Across Vault',
      description:
        'Gathers notes matching a keyword or tag and generates a comprehensive, well-structured synthesis with cross-references.',
      argsSchema: {
        topic: z.string().describe('The topic, tag, or concept to research and synthesize.'),
      },
    },
    async ({ topic }) =>
      recordedRead(vault, 'mcp.prompt.synthesize-topic', () => {
        const results = vault.searchPages(topic, 10);
        const notesContext = results
          .map((r) => {
            try {
              const read = vault.readPage(r.page.id);
              return `### [[${displayTitle(r.page)}]] (ID: ${r.page.id})\n${read.markdown}\n`;
            } catch {
              return `### [[${displayTitle(r.page)}]]\n(Unable to read page content)\n`;
            }
          })
          .join('\n---\n');

        return {
          value: {
            messages: [
              {
                role: 'user' as const,
                content: {
                  type: 'text' as const,
                  text: `You are an expert research synthesizer. I want a comprehensive conceptual synthesis on the topic: "${topic}".

Below are the most relevant pages found in my Morrow vault:
${notesContext || '(No matching pages found in vault)'}

Please provide:
1. An Executive Summary of the topic based on my personal notes.
2. Key Insights and thematic grouping of concepts.
3. Identified Gaps, contradictions, or questions that need further exploration.
4. Suggested [[wiki links]] and action items to extend my personal knowledge base.`,
                },
              },
            ],
          },
          level: highestMcpLevel([
            vault.carrierLevel(topic),
            ...results.map((r) => vault.levelOf(r.page)),
          ]),
          full: `MCP prompt synthesize-topic: "${topic}" -> ${results.map((r) => `"${displayTitle(r.page)}"`).join(', ') || '(none)'}`,
          withheld: `MCP prompt synthesize-topic: ${results.length} pages (topic and titles withheld)`,
        };
      }),
  );

  // 3. link-assistant
  server.registerPrompt(
    'link-assistant',
    {
      title: 'Link Assistant & Vault Graph Integrator',
      description:
        'Analyzes an existing note and recommends [[wiki links]] to other relevant pages currently in the vault.',
      argsSchema: {
        page: z.string().describe('ID or title of the page to analyze.'),
      },
    },
    async ({ page }) =>
      recordedRead(vault, 'mcp.prompt.link-assistant', () => {
        const read = vault.readPage(page);
        const others = vault.visiblePages().filter((p) => p.id !== read.page.id).slice(0, 200);
        const allPages = others.map((p) => `- [[${displayTitle(p)}]]`);

        return {
          value: {
            messages: [
              {
                role: 'user' as const,
                content: {
                  type: 'text' as const,
                  text: `Analyze the following note from my Morrow vault:
Title: "${displayTitle(read.page)}"
Content:
\`\`\`markdown
${read.markdown}
\`\`\`

Here is a list of other pages existing in my vault:
${allPages.join('\n')}

Please suggest relevant [[wiki links]] that should be added to this note to connect it more deeply with the rest of my vault graph. Explain why each connection makes conceptual sense.`,
                },
              },
            ],
          },
          level: highestMcpLevel([
            vault.levelOf(read.page),
            ...others.map((p) => vault.levelOf(p)),
          ]),
          full: `MCP prompt link-assistant: "${displayTitle(read.page)}" + ${others.length} titles`,
          withheld: 'MCP prompt link-assistant: a page (title withheld)',
        };
      }),
  );

  // 4. format-note
  server.registerPrompt(
    'format-note',
    {
      title: 'Format Raw Notes into Morrow Markdown',
      description:
        'Transforms messy thoughts, meeting transcripts, or brainstorms into beautifully formatted Morrow Markdown with headers, tasks [ ], callouts [!note], and tags.',
      argsSchema: {
        rawText: z.string().describe('Unstructured notes, meeting notes, or rough transcript.'),
      },
    },
    async ({ rawText }) =>
      recordedRead(vault, 'mcp.prompt.format-note', () => ({
        value: {
          messages: [
            {
              role: 'user' as const,
              content: {
                type: 'text' as const,
                text: `Format the following raw text into clean, professional Morrow Markdown:

Guidelines:
- Use clear headings (#, ##, ###).
- Convert actionable items into checkbox tasks: \`- [ ] Task description\`.
- Use Morrow callouts for key insights or warnings: \`> [!note] Observation\` or \`> [!important] Takeaway\`.
- Keep existing frontmatter if present or add reasonable tags like \`#meeting\` or \`#notes\`.

Raw input:
\`\`\`
${rawText}
\`\`\``,
              },
            },
          ],
        },
        // caller-supplied text only, but it may quote vault material
        level: vault.carrierLevel(rawText),
        full: 'MCP prompt format-note: caller text formatted',
        withheld: 'MCP prompt format-note: caller text formatted (details withheld)',
      })),
  );
}
