export function buildReviewQueue(catalog, rankings) {
  const pool = new Set(Object.values(rankings ?? {}).flatMap(ids => ids.slice(0, 5)));
  const queued = catalog.filter(dua => pool.has(dua.id));
  const remaining = catalog.filter(dua => !pool.has(dua.id));
  return { pool, queue: [...queued, ...remaining] };
}

export function gradeCards(query, ids, grade) {
  const updated = { ...query.grades };
  let changed = false;
  for (const id of ids) {
    if (grade === null) {
      if (!Object.hasOwn(updated, id)) continue;
      delete updated[id];
    } else {
      if (updated[id] === grade) continue;
      updated[id] = grade;
    }
    changed = true;
  }
  return changed ? { ...query, grades: updated, review: null } : query;
}

export function finishReview(query, catalogIds, topIds, reviewer, remainingAreIrrelevant = false) {
  const missing = [...catalogIds].filter(id => !Object.hasOwn(query.grades, id));
  if (missing.length && !remainingAreIrrelevant) {
    throw new Error(`${missing.length} catalog entries are ungraded. Use catalog ungraded to review them.`);
  }
  if (missing.length && [...topIds].some(id => !Object.hasOwn(query.grades, id))) {
    throw new Error("Grade every displayed top-five result before marking the remaining entries irrelevant.");
  }
  const grades = { ...query.grades };
  for (const id of missing) grades[id] = 0;
  return { ...query, grades, review: reviewer };
}
