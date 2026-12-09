export function gradeCards(query, ids, grade) {
  const updated = { ...query.grades };
  for (const id of ids) {
    if (grade === null) delete updated[id];
    else updated[id] = grade;
  }
  return { ...query, grades: updated, review: null };
}

export function finishReview(query, catalogIds, topIds, reviewer, remainingAreIrrelevant = false) {
  const missing = [...catalogIds].filter(id => !Object.hasOwn(query.grades, id));
  if (missing.length && !remainingAreIrrelevant) {
    throw new Error(`${missing.length} catalog entries are ungraded. Use catalog ungraded to review them.`);
  }
  if (missing.length && topIds.some(id => !Object.hasOwn(query.grades, id))) {
    throw new Error("Grade every displayed top-five result before marking the remaining entries irrelevant.");
  }
  const grades = { ...query.grades };
  for (const id of missing) grades[id] = 0;
  return { ...query, grades, review: reviewer };
}
