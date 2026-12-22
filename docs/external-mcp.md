# External Coding Agents (MCP)

Let terminal coding agents such as Claude Code or Codex read your currently active Chrome tab (web pages or open PDFs) through a local, read-only MCP server exposed by AI Side Panel.

## Setup

1. Build the helper if you haven't already (`npm run build`), and open the AI Side Panel extension **Settings** (Options).
2. Under **External Coding Agents (MCP)**, turn on **Let coding agents on this computer read your current tab (MCP)** (off by default).
3. Copy the command shown on the Options page and run it once in your terminal:

   **Claude Code**
   ```sh
   claude mcp add aisp-browser -- node "<abs path>\dist\helper\src\index.js" --external-mcp
   ```

   **Codex**
   ```sh
   codex mcp add aisp-browser -- node "<abs path>\dist\helper\src\index.js" --external-mcp
   ```

4. Keep the AI Side Panel open in Chrome when you want an agent to read the active tab. Once the last side panel is closed, every read is refused with a message asking to open it, because no panel is there to show that the tab is being read. The helper itself may stay up for the "keep ready" time set in Options (1 minute by default); when it stops, it removes its local discovery file (`%LOCALAPPDATA%\ai-side-panel\external-mcp.json`).

## What external agents can access

- **Read-only, active tab only:** `get_current_tab`, `get_page_text`, `get_selection`, `get_accessibility_tree`, `screenshot`, `doc_outline`, `doc_search`, and `doc_read`.
- **Blocked:** `list_tabs`, `search_history`, `highlight_elements`, and all mutating actions (`navigate`, `click`, `type`, `scroll`).
- **Privacy & visibility:** Password, payment, and one-time-code fields remain masked. Whenever an external agent reads the active tab, the side panel shows a notice (`A coding agent read this tab (<tool>)`) while the call runs and for 5 seconds afterward. You can turn access off at any time in Options.
