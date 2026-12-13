// Live previews with Cloud Render never start a screen picker, even if it is
// exposed by a mobile browser. Local/standalone previews use the page helper.
async function selectReviewCapture({ cloud, helper, tab, retry, onHelperError }) {
  if (cloud) return cloud();
  if (retry && tab) return tab();
  if (helper) {
    try { return await helper(); }
    catch (error) {
      onHelperError?.(error);
      if (!tab) throw Error(error.message + ' Add a screenshot of the marked view.');
    }
  }
  if (tab) return tab();
  throw Error('Automatic capture is unavailable. Add a screenshot of the marked view.');
}
