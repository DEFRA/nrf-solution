# Adding a new custom event to a page template

1. **Identify the event name and payload fields.** Match the naming used by the client-side
   draw flow in `boundary-info.js` if the event relates to boundary validation, so GTM
   tags can use the same trigger.

2. **Add a `<script>` block to the page template** (or a shared partial if the event appears
   on multiple pages). Gate it with the full three-variable condition. Add a `data-testid`
   attribute for test targeting:

   ```njk
   {% if analyticsEnabled and gtmId and areAnalyticsCookiesAccepted and myDataCondition %}
   <script nonce="{{ nonce }}" data-testid="gtm-my-event">
     window.dataLayer = window.dataLayer || [];
     window.dataLayer.push({
       event: 'my_event_name',
       my_field: {{ myValue | dump | safe }},
       my_optional_field: {{ optionalValue | dump | safe if optionalValue else 'undefined' }}
     });
   </script>
   {% endif %}
   ```

   Use `| dump | safe` to JSON-encode string values. Use `… if value else 'undefined'` for
   optional fields so the JS variable is literally `undefined` (not `null` or `""`).

3. **Position the block after `{{ super() }}`** if the block extends a layout block. This
   ensures the GTM init snippet (`data-testid="gtm-head"`) appears before the custom push,
   so the event lands in the data model before the Page View event fires.

4. **Pass any required data from the view model.** If the data comes from the session cache,
   use optional chaining when accessing nested properties to avoid TypeErrors on direct
   navigation or expired sessions (e.g. `quoteData.boundaryGeojson?.intersectingExcludedAreas`).

See `frontend/src/server/quote/excluded-area/index.njk` for a worked example (`rlb_intersection_areas`
event) and `frontend/src/server/common/templates/partials/gtm-upload-result.njk` for a shared
partial example (`rlb_boundary_validation` event).
