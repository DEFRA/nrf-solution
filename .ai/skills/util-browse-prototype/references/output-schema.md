# Output schema

One object per page extracted.

```json
[{
  "metadata": {
    "urlPath": "/path/to/page",
    "title": "Page title",
    "pageType": "form | content | confirmation"
  },
  "content": [
    { "style": "Headings", "level": 1, "text": "..." },
    { "style": "Paragraphs", "text": "..." },
    { "style": "Links", "text": "..." },
    { "component": "Panel", "nunjucksMacro": "govukPanel", "titleText": "...", "text": "..." },
    { "component": "Button", "nunjucksMacro": "govukButton", "text": "..." },
    { "component": "Radios", "nunjucksMacro": "govukRadios", "name": "...", "fieldset": { "legend": { "text": "..." } }, "hint": { "text": "..." }, "items": [{ "value": "...", "text": "..." }] },
    { "component": "Checkboxes", "nunjucksMacro": "govukCheckboxes", "name": "...", "fieldset": { "legend": { "text": "..." } }, "hint": { "text": "..." }, "items": [{ "value": "...", "text": "..." }] },
    { "component": "Text input", "nunjucksMacro": "govukInput", "id": "...", "name": "...", "label": { "text": "..." }, "hint": { "text": "..." } },
    { "component": "Textarea", "nunjucksMacro": "govukTextarea", "id": "...", "name": "...", "label": { "text": "..." }, "hint": { "text": "..." } },
    { "component": "Select", "nunjucksMacro": "govukSelect", "id": "...", "name": "...", "label": { "text": "..." }, "hint": { "text": "..." } },
    { "component": "Date input", "nunjucksMacro": "govukDateInput", "id": "...", "namePrefix": "...", "fieldset": { "legend": { "text": "..." } }, "hint": { "text": "..." } },
    { "component": "File upload", "nunjucksMacro": "govukFileUpload", "id": "...", "name": "...", "label": { "text": "..." }, "hint": { "text": "..." } }
  ],
  "nextSteps": [
    { "action": "Continue", "goToPage": "/next/page/path" }
  ]
}]
```

The `hint` property is omitted when no hint text is present. `nextSteps` is empty when the page has no outgoing navigation (e.g. a confirmation page) or when this skill was only asked to extract a single page — flag this to the user so they can wire navigation manually if needed.
