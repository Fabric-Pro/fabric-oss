-- Per-folder switch for transcribing MP4 recordings (Fizzy #3634). Folders
-- connected before this ships keep it off until someone turns it on; a folder
-- connected afterwards is created with it on by the application.
ALTER TABLE "project_transcript_folder" ADD COLUMN "transcribeRecordings" BOOLEAN NOT NULL DEFAULT false;
