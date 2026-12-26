-- Add `excused` to TaskStatus (MySQL tasks.status enum)
ALTER TABLE `tasks`
  MODIFY `status` ENUM(
    'pending',
    'in_progress',
    'pending_review',
    'overdue',
    'on_hold',
    'excused',
    'completed'
  ) NOT NULL;