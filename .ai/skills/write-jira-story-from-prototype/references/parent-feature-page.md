# Parent feature page

Only when a Confluence page was supplied.

1. **Before drafting**, fetch it with `node .ai/skills/tools/confluence/page.mjs PAGE json` and look in the body for a Jira epic link (a `/browse/NRF2-123` URL or a Jira issue macro). If exactly one epic is found, use its key as `--parent` when creating. If none or several are found, don't guess: create without a parent and list it in your report. Use the page only for this; don't mine it for story content.
2. **Description:** add a final line to the description, after Non-functional requirements: `*Feature specification*: [+<page title>+|<page URL>]` (page URL without tracking parameters). Skip it if the description already links the page.
3. **After creating or updating the ticket**, write the ticket link onto the page with `node .ai/skills/tools/confluence/add-jira-link.mjs PAGE JIRA_KEY JIRA_URL`, unless the page already links that key. If the script fails, stop and report the exact error.
