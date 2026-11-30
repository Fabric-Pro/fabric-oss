-- Parlume end reason for an automatic join whose series' selection was
-- withdrawn before Parlume asked the meeting provider to join, so no bot was
-- sent (own migration: ALTER TYPE ... ADD VALUE).
ALTER TYPE "parlume_meeting_end_reason" ADD VALUE IF NOT EXISTS 'SELECTION_WITHDRAWN';
