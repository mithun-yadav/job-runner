-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" TEXT NOT NULL PRIMARY KEY,
    "json" JSONB NOT NULL,
    CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "resumes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "parsed_json" JSONB,
    CONSTRAINT "resumes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "external_id" TEXT,
    "url" TEXT NOT NULL,
    "apply_url" TEXT,
    "company" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "remote" BOOLEAN,
    "salary_min" REAL,
    "salary_max" REAL,
    "currency" TEXT,
    "description" TEXT NOT NULL,
    "ats_type" TEXT,
    "status" TEXT NOT NULL DEFAULT 'discovered',
    "discovered_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dedupe_hash" TEXT,
    "details" JSONB,
    CONSTRAINT "jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "scores" (
    "job_id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "fit_score" INTEGER NOT NULL,
    "matched_skills" JSONB NOT NULL,
    "missing_skills" JSONB NOT NULL,
    "red_flags" JSONB NOT NULL,
    "seniority_match" TEXT,
    "rationale" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    CONSTRAINT "scores_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "scores_user_id_job_id_fkey" FOREIGN KEY ("user_id", "job_id") REFERENCES "jobs" ("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "applications" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "job_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "resume_path" TEXT,
    "cover_letter" TEXT,
    "answers_json" JSONB,
    "ats_keyword_coverage" REAL,
    "status" TEXT NOT NULL,
    "submitted_at" DATETIME,
    "error" TEXT,
    "screenshot_path" TEXT,
    "confirmation_path" TEXT,
    CONSTRAINT "applications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "applications_user_id_job_id_fkey" FOREIGN KEY ("user_id", "job_id") REFERENCES "jobs" ("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "application_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "events_user_id_application_id_fkey" FOREIGN KEY ("user_id", "application_id") REFERENCES "applications" ("user_id", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "resumes_user_id_source_path_key" ON "resumes"("user_id", "source_path");

-- CreateIndex
CREATE INDEX "jobs_user_id_status_idx" ON "jobs"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_user_id_id_key" ON "jobs"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_user_id_url_key" ON "jobs"("user_id", "url");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_user_id_dedupe_hash_key" ON "jobs"("user_id", "dedupe_hash");

-- CreateIndex
CREATE INDEX "scores_user_id_fit_score_idx" ON "scores"("user_id", "fit_score");

-- CreateIndex
CREATE UNIQUE INDEX "scores_user_id_job_id_key" ON "scores"("user_id", "job_id");

-- CreateIndex
CREATE UNIQUE INDEX "applications_job_id_key" ON "applications"("job_id");

-- CreateIndex
CREATE INDEX "applications_user_id_submitted_at_idx" ON "applications"("user_id", "submitted_at");

-- CreateIndex
CREATE UNIQUE INDEX "applications_user_id_id_key" ON "applications"("user_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "applications_user_id_job_id_key" ON "applications"("user_id", "job_id");

-- CreateIndex
CREATE INDEX "events_user_id_application_id_at_idx" ON "events"("user_id", "application_id", "at");
