import { Router } from "express";
import {
  getAllTasks,
  getMyTasks,
  getTaskById,
  createTask,
  updateTask,
  deleteTask,
  holdTask,
  resumeTask,
  excuseTask,
  startTask,
  submitTaskForReview,
  approveTask,
  rejectTask,
  transferTask,
  getMonthlyGraphData,
  getYearlyGraphData,
  getDashboardMetrics,
  getTasksReport,
  getTaskFormClients,
} from "./task.controller.js";

const router = Router();

router.get("/graph/monthly", getMonthlyGraphData);
router.get("/graph/yearly", getYearlyGraphData);
router.get("/metrics", getDashboardMetrics);
router.get("/assigned/me", getMyTasks);
router.get("/mine", getMyTasks);
router.get("/", getAllTasks);
router.get("/report/data", getTasksReport);
router.get("/form/clients", getTaskFormClients);
router.get("/:id", getTaskById);
router.post("/", createTask);
router.post("/:id/hold", holdTask);
router.post("/:id/resume", resumeTask);
router.post("/:id/excuse", excuseTask);
router.post("/:id/start", startTask);
router.post("/:id/submit-review", submitTaskForReview);
router.post("/:id/approve", approveTask);
router.post("/:id/reject", rejectTask);
router.post("/:id/transfer", transferTask);
router.put("/:id", updateTask);
router.delete("/:id", deleteTask);

export default router;
