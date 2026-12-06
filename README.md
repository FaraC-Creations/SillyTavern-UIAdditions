# UI Additions

Additions to SillyTavern's interface:

- **Story home page:** replaces the welcome page with a grid of story cards, told apart by their lorebook, with covers (uploaded, picked or generated), branches stacked together, search, and sorting by recency, lorebook or character.
- **Character list and pop-up editor:** hides groups from the character list, shows it as one scrolling list with the search box in its toolbar, and opens a pop-up editor when you click a character, so you can view and edit their card without leaving your chat.
- **Wand menu tabs:** splits the wand menu into **Core** (SillyTavern's own tools) and **Extensions** (items added by extensions you installed), with a tab bar at the bottom.
- **Separate Continue:** continue in a new message. Whoever spoke last writes again and nobody else replies, in groups too.
- **Click Away to Save Edits:** clicking away from a message you're editing saves it; Click to Edit puts the cursor where you click; and closing an edit keeps your place on screen.
- **Group turn order:** in group chats. Switch members on and off, drag them into reply order, add and remove members, pick the reply strategy, and make everyone reply in order.
- **TTS player bar:** a player above the chat input for SillyTavern's TTS extension: narrate the latest message, replay earlier clips, seek, Auto Generation and volume.
- **Lorebook entries:** in chats whose lorebooks have always-active entries. Switch those entries on and off and nest them up to three levels deep, so a child only fires while its parent is on.
- **Lorebook covers:** cover art for each lorebook, shown on the story home page and settable from SillyTavern's World Info editor (and from UniversalGenerator's lorebook generator).

## Requirements

- SillyTavern 1.19 or newer.
- The **[Extension Framework](https://github.com/FaraC-Creations/SillyTavern-Framework)** extension (`SillyTavern-Framework`), version 2.x, for its windows, settings, notifications, cover prompts and pictures. Without it, UI Additions doesn't start, and its drawer says what to install.
- Optional: SillyTavern's **Image Generation** extension (for generated covers) and **TTS** extension (for the player bar).

## Install

1. Install the **[Extension Framework](https://github.com/FaraC-Creations/SillyTavern-Framework)** first.
2. In SillyTavern, open **Extensions → Install extension** and paste this repository's URL. Or copy the `SillyTavern-UIAdditions` folder into `SillyTavern/data/<your-user>/extensions/` or `SillyTavern/public/scripts/extensions/third-party/` (the folder must contain `manifest.json` directly).
3. Reload SillyTavern.

## Settings

Find the **UI Additions** drawer in the left column of the Extensions page, next to the **Extension Framework** drawer.

At the top: **Interface size** (of UI Additions' pop-up windows: the character editor and the cover windows) and **Connection** (used to write cover prompts), then a **Reasoning** group for cover prompts: reasoning mode, extra tokens, continues, retry and the little-room cutoff (explained in the Extension Framework drawer). Each has **Use framework default**: ticked, it follows the Extension Framework drawer; unticked, UI Additions keeps its own value.

**Character list** section:
- **Hide groups** in the character list (and its "Show only groups" filter).
- **Clicking a character opens the pop-up editor** (instead of their latest chat).
- **Use pages:** off by default, so the list is one scrolling list with the search box in the toolbar row. Turn it on if a very long list gets slow; your old page size comes back, and the search box goes back to its usual place. (If you remove UI Additions while pages are off, pick a page size in the list's page-size menu to get pages back.)

**Persona list** section:
- **Use pages:** off by default, so SillyTavern's persona list is one scrolling list. Turn it on to get SillyTavern's pages back (your old page size comes back).
- **Pop-up mode** (off by default; for phones and small screens): the persona details column is hidden. Click a persona once to select it, as always; click it again (or double-click) to open a pop-up with its details: SillyTavern's own name and buttons, description, position, connections, and the global persona settings (collapsed). Everything there works and saves exactly as in the panel.

**Answer now** section:
- **Answer now button on the input bar** (on by default): right of the wand, shown only while the AI is thinking (a chat reply, or an extension's request). It stops the thinking and asks for the answer from it right away, with reasoning off. **Answer now** is always in the wand menu's Extensions tab too.

**Separate Continue** section:
- **Show in the wand menu** and **Show a button in the input bar** (right of the wand).
- **Prompt text** (default `[continue]`) and **Prompt role** (System, User or Assistant): the one-shot instruction used when a character continues.

**Click Away to Save Edits** section:
- **Save and close message edits when clicking away from the edit box.**
- **Click to Edit: put the cursor where I click.** This needs SillyTavern's own Click to Edit option to be on; the drawer warns if it isn't.
- **Keep my place when an edit closes.**

**TTS player bar** section:
- **Player bar above the chat input** (on by default; the bar is hidden anyway while SillyTavern's TTS extension is off).
- **Show it now:** the bar also comes back by itself when a clip starts.
- **Bar size** (50–200%, per device) and **Clips to keep** (1–50, default 10).

**Wand menu** section:
- **Split the wand menu into Core and Extensions tabs** (on by default; turn it off for the normal menu).

**Story home page** section:
- **Replace the welcome page** (turn it off to get SillyTavern's own page back, exactly as it was)
- **Chats to load** (default 100; branches only stack with chats that are loaded)
- **Card size** (50–200%) and **Reset size**

Each floating panel has its own section:
- **Show the panel**
- **Panel size** (50–200%)
- **Reset size** and **Reset position**

You can also show or hide each panel from the Extensions menu (magic wand).

Both panels share a few controls:
- **Moving:** drag the header. With the header focused, the arrow keys move it too (Shift for bigger steps); a double-click on the header or Home puts it back. The position is remembered on this device.
- **Resizing:** while a panel is expanded, a small grip in its bottom-right corner resizes it.
- **Chevron:** collapses or expands the panel.
- **✕ in the header:** hides the panel.

## Story home page

When no chat is open, SillyTavern's welcome page is replaced by a grid of your stories, newest first. The chat input, the assistant's greeting and the welcome shortcuts are hidden; they come back as soon as you open a chat.

**Header**
- **Search:** matches titles, lorebooks, characters (including group members) and the last message.
- **Recent / Lorebook / Character / Groups:**
  - **Recent:** one grid, newest first.
  - **Lorebook:** a section per lorebook (stories with no lorebook last).
  - **Character:** a section per character. A group story appears under every member.
  - **Groups:** group stories only, in sections by who is in the group; groups with the same members share a section.
  - Your choice is remembered.
- **View hidden:** when on, the page shows only your hidden stories (the heading changes to "Hidden stories"); when off, only the others. Search and the sorts work the same in both. It's off each time the page opens.
- **Start Scenario** (shown when UniversalGenerator is installed) and **Temporary Chat**.
- **Reload** (↻) re-reads your chats.

**Cards**
- **Cover:** the story's own cover, else its lorebook's cover, else a coloured tile. The tile's colour comes from the lorebook's name, so stories from the same lorebook always match.
- **Title:** the chat's name. Default timestamp names show as "Untitled · Nov 25"; rename a story to give it a real title.
- **Lorebook chip** (same colour as the tile), the character (or the group's name and members), two lines of the last message, when you last played and how many messages there are.
- **Click a character** (or a group member's avatar, or the avatar on a section header) to open them in the pop-up editor.
- **Click** a card (or press Enter) to open the story.
- **Click the title** to rename the story. Enter (or clicking away) saves, Escape cancels.
- **Click the lorebook chip** to open that lorebook in the editor.
- **Top right of the cover:** **Pin** keeps a story at the front (SillyTavern's own pinned chats are copied in the first time), and the **picture** button sets its cover.
- **Top left of the cover:** **Delete** (asks first; on a stacked card it deletes only the version shown), then **Hide** (the eye), which takes the story off the page without deleting anything. In the View hidden page the same button is **Unhide**. Hiding a stacked story hides all its versions.
- **Empty chats are hidden.** The footer says how many, and how many stories you've hidden.

**Branches.** A branch is stacked with the chat it came from. The card shows the version you played most recently, marked "branch 12" (or "branch 12 of …" if the original has another name), with a badge giving the number of versions. Click the badge to see every version and open any of them; the original is marked.

**Covers.** Click the picture button on a card, or the picture button next to a lorebook's name when sorting by lorebook:
- **Story cover:** for that story (all its versions). Without one, the story uses its lorebook's cover.
- **Lorebook cover** (the lorebook's cover art): used by every story with no cover of its own whose chat lorebook is that lorebook, or whose characters' lorebook is. Also shown, set, generated or removed from **SillyTavern's World Info editor** (the picture button next to the lorebook's buttons) and from UniversalGenerator's lorebook generator.
- **Upload image:** saved in your SillyTavern user images, in a folder called "UI Additions covers".
- **Choose existing:** any image in your user images folders (your covers folder first).
- **Generate:** opens the Extension Framework's picture workbench. Above it you can say what the cover should show, and pick:
  - **Framing** ("Cover" lets the AI choose).
  - **Filter:** the kit's filters (Anime, Black & white, Cinematic, Photographic, Storybook, Moody, Pastel…) change how the prompt is written. Remembered.
  - **Prompt format** (natural sentences or tags).
  - **Art style:** not written by the AI; the kit adds a fixed style line when drawing (shown under the prompt as "Added when drawing"), so you can redraw the same prompt in another style.
  - **Context sent to the AI** (collapsed) is the same panel UniversalGenerator uses. By default it holds the story's lorebook (its constant entries) and **the story's recent messages**, with a slider for how many. Add lorebooks (click one to choose its entries), characters and personas, and pick the connection profile. It shows roughly how many tokens the context takes. The story's title is always included.
  - **Image settings** (collapsed) holds the aspect ratio (portrait 2:3 by default), steps, CFG and seed.
  - **Generate** works in two steps: the AI first writes a **description** of the picture from the context, then converts it into the **image prompt** (with the filter applied). The description is collapsed above the prompt; open it to read or edit it and press **Convert again**, or press **New prompt** to have only the prompt rewritten from it. Edit the prompt or **Regenerate**, then **Draw picture**, **Draw again** until you like it, and **Use as cover**.
  - **Streaming:** if streaming is on for your connection (Chat Completion or Text Completion), the description and then the prompt stream in as they're written. The connection and reasoning settings at the top of the drawer apply. While a reasoning model thinks, the status shows "thinking… (N words of reasoning)", the reasoning appears in a collapsed **Reasoning** box (never in the text boxes), and **Answer now** stops it and asks for the answer. **Stop** (or SillyTavern's own stop button) keeps what was written so far; a stopped description isn't converted. For other connection types, or if streaming fails before any text arrives, the text appears all at once.
  - **The window** moves by its header bar and resizes from its bottom-right corner; × in the header closes it. Its size and place are remembered on this device.
  - If you close it without using the picture, the description, prompt, picture and context choices are kept for that story until you reload SillyTavern.
  - Drawing uses SillyTavern's Image Generation extension and its settings; if that's off, you can still write the prompt and copy it.

Covers, pins and hidden stories are saved in the extension's settings, not in your chat files. They follow a chat when it's renamed anywhere in SillyTavern, and branches stay stacked with an original that was renamed.

## Character list and pop-up editor

**The list.** Groups are hidden, and the list scrolls as a whole instead of in pages. The search box sits in the toolbar row with the grid-view and bulk-edit buttons. It's SillyTavern's own search, which matches names, tags, descriptions and more. Tags, favourites, sorting, tag folders and bulk edit work as usual.

**Clicking a character** opens the pop-up editor, and your chat stays as it is (also for the open chat's own character and the members of an open group chat). Clicking an avatar in the turn-order panel opens it too. In bulk-edit mode, clicks select characters as usual.
- **Characters in the open chat:** SillyTavern's own editor may hold the same card, and it saves its whole form whenever you edit there. So after every save in the pop-up, SillyTavern's editor is refilled with the saved card (no old text can be written back), and when SillyTavern saves the card, the pop-up reloads it (if you have unsaved edits in the pop-up, it says so and lets you Revert or Save). For them, **Latest chat** becomes **Full editor**: SillyTavern's own editor, staying in the chat (renaming, duplicating, exporting and deleting are there).

**Extension buttons:** buttons other extensions add to every character, such as the Toolbox's **Tool Response**, sit in the pop-up's button row, labelled.

**The pop-up editor** shows and edits a character's card without opening their chat:
- **Header bar:** their name and favourite star; drag it to move the window, × to close.
- **Below it:** their image (click to change it), file name and tags (remove with ×, add with "+ tag").
- **Buttons:**
  - **Save** (or Ctrl+S) and **Revert**
  - **Generate sections:** UniversalGenerator's "generate sections for this character", if UniversalGenerator is installed
  - **RPG Kit:** opens their RPG sheet, if RPG Kit is installed
  - **Latest chat:** closes the pop-up and opens their most recent chat. For a character in the open chat: **Full editor**, SillyTavern's own editor, staying in the chat
- **Sections:**
  - Description
  - First message and alternate greetings (add or remove them)
  - Personality and scenario
  - Example messages
  - Character's note (text, depth and role)
  - Prompt overrides (main prompt and post-history instructions)
  - Lorebook and group settings (character lorebook and talkativeness)
  - Creator's notes and metadata (creator's notes, created by, version)
- **Window:** moves by its header bar and resizes from its bottom-right corner; it remembers its size and place on this device.

**How it saves.** Save is only enabled once something differs from the card, and closing without changes never asks. (Imported cards often have Windows line endings or a talkativeness between the slider's 5% steps; those don't count as changes, and aren't rewritten unless you edit that field.) Only the fields you changed are written, with the same server request that SillyTavern's bulk editor and UniversalGenerator use. Everything else on the card, including other extensions' data such as RPG Kit sheets, is left as it is. SillyTavern's copy of the character is refreshed afterwards.

**Safeguards:**
- **Unsaved changes:** closing, generating sections or going to their chat asks first: Save, Don't save, or Stay.
- **Changed elsewhere:** if UniversalGenerator (or SillyTavern) changes the card while the pop-up is open, the pop-up reloads it. If you had unsaved edits, it tells you instead.

**Left to SillyTavern's full editor:** renaming, duplicating, exporting and deleting a character; extra lorebooks; and embedded regex scripts. Use Latest chat (or Full editor, for a character in the open chat) to get there.

## Wand menu tabs

The wand menu next to the chat box gets a tab bar along its bottom:
- **Core:** SillyTavern's built-in tools (Data Bank, attach file, image generation, captions, gallery, TTS, token counter, dice, translate and so on).
- **Extensions:** everything that extensions you installed add to the menu (Toolbox, RPG Kit, UI Additions and others).
- **Counts:** each tab shows how many items it has; items an extension has hidden aren't counted.
- **Switching:** click a tab (or use ←/→ on a focused tab). The menu stays open, and it reopens on the tab you used last.
- **Only one kind of item?** The tab bar is hidden and the menu looks as usual.

How it decides: SillyTavern's menu has a fixed slot for each built-in tool, and those slots make up **Core**. Installed extensions add their items to the end of the menu instead, and those make up **Extensions**, including ones added later. Nothing is moved; the other tab's items are only hidden, so every extension's menu items keep working. (An installed extension that put its item inside one of SillyTavern's built-in slots would show under Core.)

## Separate Continue

A "continue" that writes a **new message** instead of extending the last one. Use the wand menu item **Continue (new message)**, the optional `»` button in the input bar, or `/sepcontinue`.

It looks at the last message in the chat, skipping hidden messages and `/sys` notes:
- **From a character:** that character, and only that character, writes a new message. A one-shot prompt (default `[continue]`) is added after the chat for that one reply and then removed; it's never saved. In a group this ignores the group's reply order entirely, so nobody else replies and nothing follows. The speaker is identified by their avatar, so it works even if two characters share a name. If that character has since left the group, it tells you instead.
- **From your persona:** SillyTavern's standard **Impersonate** writes your persona's next message, which is then posted as your persona. Nobody replies to it. If you press Stop, what was written stays in the input box instead of being posted.

Anything you'd typed in the input box is set aside while it runs and put back afterwards, so it's never sent by accident.

Group Auto Mode, if you use it, works as usual.

## Click Away to Save Edits

**Click away to save.** While a message (or reasoning block) is open for editing, clicking anywhere outside the editor saves your changes and closes it, as if you'd pressed ✓. The click then does whatever it normally would.
- **Part of the editor (doesn't save):** the edit box, the edit toolbar, and that message's reasoning block.
- **Never counts as clicking away:** popups, toasts and autocomplete menus; dragging a scrollbar; right- and middle-clicks.

**Click to Edit: cursor where you click.** With SillyTavern's own Click to Edit option on, clicking a message's text opens the editor with the cursor at the spot you clicked, and the line stays under your pointer. The edit box shows raw text, so the spot is found by matching the words around your click, ignoring formatting marks.

**Keep my place.**
- **The problem:** the edit box shows raw text, which is usually taller than the formatted message (blank lines, `*` and `**` marks), and long edits scroll inside the box. So when an edit closes, the text you were looking at would normally jump.
- **What it does:** just before the editor closes (clicking away, ✓, Enter or cancelling), it notes the line of text in the middle of the visible part of the edit box. After the message is re-drawn, it scrolls so that same text is back at the same height on screen.
- **If the edit box was scrolled out of view,** the first message on screen stays where it is instead.
- **Near the very end of the chat** there may not be enough room below to scroll that far, so it gets as close as it can.

## TTS player bar

A bar above the chat input that controls SillyTavern's TTS extension. From left to right:

- **Narrate latest** (speech bubble): narrates the most recent character, persona or system message. Its spinner shows whenever TTS is generating audio. If that message already has a stored clip and its text hasn't changed, the stored clip plays instead.
- **Previous / Play-pause / Next** step through stored clips. Pausing holds the TTS queue.
- **Seek bar** with the current time and duration.
- **Clip list**: the stored clips, with speaker, text and duration; click one to play it. Text read aloud from another extension's window (such as UniversalGenerator's Read aloud) appears here too, marked **read aloud**.
- **Auto**: SillyTavern's Auto Generation setting, kept in sync with its checkbox. When on, new messages are narrated, and a stored clip continues to the next clip of the same kind: chat clips skip read-aloud clips, and the other way round. After the newest clip, it waits for the next one.
- **Volume** and mute, remembered on this device.
- **×**: stops all TTS playback (queued clips are cancelled) and hides the bar. The next narration brings it back.

**System messages** (`/sys` and `/comment`) and **speakers missing from the voice map** (for example a persona you switched to mid-chat) are narrated with the **[Default Voice]** entry of the TTS voice map; give it a voice in the TTS settings. Persona messages are auto-narrated only when the TTS setting **Narrate user messages** is on.

**Stored clips** are kept in memory up to **Clips to keep**, and cleared when you change chats or reload.

**Limitations:** works with providers that play through SillyTavern's audio element (Kokoro, OpenAI, ElevenLabs, Edge and others), not the System (browser speech) provider. With "Narrate by paragraphs" or multi-voice splitting, each part is a separate clip.

## Group turn order

**Header**

| Control | What it does |
|---|---|
| Strategy badge (e.g. "List ▾") | Picks Manual, Natural, List or Pooled |
| Person-plus icon | Opens a window to add characters (they go to the end of the order, switched on); × closes it |

**Each member**

| Control | What it does |
|---|---|
| Grip (⠿) | Drag to reorder. On a computer you can also press ↑/↓ |
| Extension buttons | Buttons other extensions add to every character, such as the Toolbox's Tool Response; lit when on |
| Speech bubble | Makes that member reply now |
| Toggle | Includes or skips that member |
| Red ✕ | Removes that member from the group (asks first) |

**Everyone reply** (under the list): every switched-on member replies once, top to bottom, whatever the strategy. Text in the message box is sent first. **Stop** (or SillyTavern's own stop button) ends the round.

The order only decides who replies in **List** mode. The panel says when it's being ignored. Changes are saved to the group itself, exactly like SillyTavern's own group editor.

## Lorebook entries

The panel lists the **always-active** entries of one of the chat's lorebooks. Each entry shows its title, or its keywords if it has no title.

**Which lorebooks:** the chat's own lorebook, the lorebooks of the characters in the chat (every member of a group, including their additional lorebooks), the persona's lorebook, and the active global lorebooks. Lorebooks without always-active entries are left out. **Click the lorebook's name** to switch; the panel remembers the choice for each chat and otherwise starts on the chat's lorebook. Every lorebook except the chat's own is used elsewhere too, so changes made here affect it everywhere (the name's tooltip says so).

**Always-active entries:** Constant entries, and entries set up so they trigger on any text: a keyword that is a regex matching anything (such as `/.*/`, `/.+/` or `/^/`), with no secondary keys, no delay until recursion, and no probability below 100 %. SillyTavern has no other "always on" setting.

| Control | What it does |
|---|---|
| Pen (header) | Opens this lorebook in the lorebook editor |
| Magnifying glass | Opens the editor and searches for that entry |
| Toggle | Turns the entry on or off. This is the entry's real setting, saved in the lorebook |
| Grip (⠿) | Drag to arrange (see below) |

**Arranging and nesting**
- **To nest an entry,** drop it onto the middle of another entry. The target lights up when the drop is allowed, and the entry goes under it, indented.
- **To reorder or un-nest,** drop it in the gap between two entries. A line shows where it will land, at that spot's level.
- **Children move with their parent.**
- **Depth limit:** nesting goes three levels deep (parent, child, grandchild). Drops that would go deeper don't light up.
- **Keyboard:** click a grip, then press ↑/↓ to move, → to nest under the entry above, ← to un-nest.

**How nesting works**
- While a parent is off, its children and grandchildren are greyed out and striped, and they don't fire in replies.
- Their own toggles keep their state. Turning the parent back on brings back every child whose own toggle is on.
- The arrangement is saved per lorebook in the extension's settings, so every chat using that lorebook shares it. It is never written into the lorebook file.
- Holding entries back happens fresh for each reply and only affects that reply. The saved lorebook never changes. It keeps working while the panel is hidden, but not if the extension is disabled.

**Things to know**
- **The lorebook editor doesn't know about nesting.** A child held back by its parent still looks enabled there.
- **Entries that stop being always active or are deleted** leave the panel. Their children move up into their place. New always-active entries appear at the bottom.
- **Nesting applies to every lorebook the panel offers** in the open chat, whichever one is showing.
- **If you toggle an entry here while the editor has that lorebook open,** the editor reloads so it doesn't save an older copy over your change.
