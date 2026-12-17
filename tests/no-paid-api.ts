/** Runs before every test file. Without a key no test can spend money, also if .env has one (TASK-COST-001). */
delete process.env.OPENAI_API_KEY;
