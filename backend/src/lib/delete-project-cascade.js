async function deleteNotificationsForTasks(tx, taskIds) {
  if (!taskIds.length) return;
  try {
    await tx.notification.deleteMany({ where: { taskId: { in: taskIds } } });
  } catch {
    const placeholders = taskIds.map(() => "?").join(", ");
    await tx.$executeRawUnsafe(
      `DELETE FROM notifications WHERE taskId IN (${placeholders})`,
      ...taskIds,
    );
  }
}

async function collectProjectTaskIds(tx, projectId) {
  const id = String(projectId || "").trim();
  const contentRequestIds = (
    await tx.contentRequest.findMany({
      where: { projectId: id },
      select: { id: true },
    })
  ).map((row) => row.id);

  const agreementIds = (
    await tx.incomeServiceAgreement.findMany({
      where: { projectId: id },
      select: { id: true },
    })
  ).map((row) => row.id);

  const orFilters = [{ projectId: id }];
  if (contentRequestIds.length) {
    orFilters.push({ contentRequestId: { in: contentRequestIds } });
  }
  if (agreementIds.length) {
    orFilters.push({ agreementId: { in: agreementIds } });
  }

  const rows = await tx.task.findMany({
    where: { OR: orFilters },
    select: { id: true },
  });
  return [...new Set(rows.map((row) => row.id))];
}

async function deleteTasksByIds(tx, taskIds) {
  if (!taskIds.length) return;
  const chunkSize = 200;
  for (let i = 0; i < taskIds.length; i += chunkSize) {
    const chunk = taskIds.slice(i, i + chunkSize);
    await deleteNotificationsForTasks(tx, chunk);
    await tx.clientTask.deleteMany({ where: { taskId: { in: chunk } } });
    await tx.taskTransferHistory.deleteMany({ where: { taskId: { in: chunk } } });
    await tx.recurringTaskOccurrence.deleteMany({ where: { taskId: { in: chunk } } });
    await tx.task.deleteMany({ where: { id: { in: chunk } } });
  }
}

/**
 * Permanently remove a project and all of its project tasks (and dependents).
 * Keeps the client contract row — only unlinks it from the project.
 */
export async function deleteProjectCascade(tx, projectId, primaryContractId = null) {
  const id = String(projectId || "").trim();
  if (!id) throw new Error("Project id is required");

  const taskIds = await collectProjectTaskIds(tx, id);
  await deleteTasksByIds(tx, taskIds);
  await tx.task.deleteMany({ where: { projectId: id } });

  const links = await tx.projectServiceLink.findMany({
    where: { projectId: id },
    select: { id: true },
  });
  const linkIds = links.map((row) => row.id);
  const subRows = linkIds.length
    ? await tx.projectSubService.findMany({
      where: { projectServiceId: { in: linkIds } },
      select: { id: true },
    })
    : [];
  const subIds = subRows.map((row) => row.id);

  await tx.projectExtraRequest.deleteMany({
    where: {
      OR: [
        { projectId: id },
        ...(subIds.length ? [{ subServiceId: { in: subIds } }] : []),
      ],
    },
  });

  if (subIds.length) {
    await tx.projectSubService.deleteMany({ where: { id: { in: subIds } } });
  }
  if (linkIds.length) {
    await tx.projectServiceLink.deleteMany({ where: { id: { in: linkIds } } });
  }

  await tx.projectCycle.deleteMany({ where: { projectId: id } });

  await tx.contract.updateMany({ where: { projectId: id }, data: { projectId: null } });
  if (primaryContractId) {
    await tx.contract.updateMany({
      where: { id: String(primaryContractId) },
      data: { projectId: null },
    });
  }

  await tx.contentRequest.updateMany({ where: { projectId: id }, data: { projectId: null } });
  await tx.incomeServiceAgreement.updateMany({ where: { projectId: id }, data: { projectId: null } });

  await tx.project.update({ where: { id }, data: { contractId: null } });
  await tx.project.delete({ where: { id } });
}