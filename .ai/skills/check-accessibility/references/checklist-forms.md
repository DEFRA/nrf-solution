# Checklist: pages with a form

## Forms

- Every form input has an associated label via `<label for="…">`. Placeholder text is not a label.
- Fieldset-level hint text should be associated with the fieldset via `aria-describedby`. Form input level hint text should be associated with the input via `aria-describedby`.

### Validation errors

To trigger form validation, submit the form without selecting an option or entering a value. Then assess the page accessibility after it reloads.
- Errors are exposed twice: in an error summary at the top of the page (as a list of links to the offending fields) and inline next to each field via an error message. Field IDs in the summary links `href` match the field's `id` exactly.
- The inline error message for a form fieldset is associated with it (aria-describedby on the fieldset)
- Focus is managed: keyboard focus moves to the error summary when a form page reloads with a validation error. Verify via `document.activeElement` — it should be the error summary container or a child of it.
