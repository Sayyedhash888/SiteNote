const { ReviewError } = require('./review-model');

const inboxStatuses = ['open', 'fixed', 'approved', 'all'];
const claimStatuses = ['all', 'claimed', 'unclaimed'];
const inboxOrders = ['queue', 'recent', 'priority'];
const notePriorities = ['normal', 'high', 'urgent'];
const priorityRank = priority => Math.max(0, notePriorities.indexOf(priority));

function inboxOptions({ claimStatus = 'all', status = 'open', order = 'queue', limit, cursor } = {}) {
  if (!claimStatuses.includes(claimStatus) || !inboxStatuses.includes(status) || !inboxOrders.includes(order)) {
    throw new ReviewError(400, 'Choose a valid inbox status, claim filter and sort order.');
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
    throw new ReviewError(400, 'Choose an inbox page size between 1 and 100.');
  }
  if (cursor !== undefined && (typeof cursor !== 'string' || !/^[\w-]{1,80}$/.test(cursor))) {
    throw new ReviewError(400, 'Use the next cursor returned by this inbox.');
  }
  return { claimStatus, status, order, limit, cursor };
}

function inboxQuery(search) {
  const limit = search.get('limit');
  return inboxOptions({
    claimStatus: search.get('inbox') ?? undefined, status: search.get('status') ?? undefined,
    order: search.get('order') ?? undefined, limit: limit === null ? undefined : /^\d+$/.test(limit) ? Number(limit) : NaN,
    cursor: search.get('cursor') ?? undefined
  });
}

function selectInbox(items, input) {
  const { claimStatus, status, order, limit, cursor } = inboxOptions(input);
  const paged = limit !== undefined || cursor !== undefined;
  const notes = items.filter(item => item.aiRequestedAt && (status === 'all' || status === item.status) &&
    (claimStatus === 'all' || (claimStatus === 'claimed') === !!item.claimedBy)).sort((a, b) => {
    if (order === 'priority') {
      const orderByPriority = priorityRank(b.priority) - priorityRank(a.priority);
      if (orderByPriority) return orderByPriority;
    }
    const date = a.aiRequestedAt.localeCompare(b.aiRequestedAt);
    return (order === 'queue' ? date : -date) || (paged ? a.id.localeCompare(b.id) : 0);
  });
  if (!paged) return { notes };
  const previous = cursor === undefined ? -1 : notes.findIndex(note => note.id === cursor);
  if (cursor !== undefined && previous < 0) throw new ReviewError(400, 'The inbox changed or that cursor does not belong to this view. Start again without a cursor.');
  const start = previous + 1;
  const page = notes.slice(start, start + (limit ?? 25));
  return { notes: page, nextCursor: start + page.length < notes.length ? page.at(-1).id : null, total: notes.length };
}

module.exports = { inboxStatuses, claimStatuses, inboxOrders, notePriorities, inboxQuery, selectInbox };
