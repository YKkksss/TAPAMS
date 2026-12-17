-- 仅在空数据卷的首次初始化时执行。Goose 负责创建 app 模式和后续业务表。
\set ON_ERROR_STOP on
\getenv migrate_password MIGRATE_DB_PASSWORD
\getenv api_password API_DB_PASSWORD
\getenv worker_password WORKER_DB_PASSWORD

BEGIN;
CREATE ROLE tapams_migrate LOGIN PASSWORD :'migrate_password';
CREATE ROLE tapams_api LOGIN PASSWORD :'api_password';
CREATE ROLE tapams_worker LOGIN PASSWORD :'worker_password';

REVOKE ALL ON DATABASE tapams FROM PUBLIC;
GRANT CONNECT ON DATABASE tapams TO tapams_migrate, tapams_api, tapams_worker;
GRANT CREATE ON DATABASE tapams TO tapams_migrate;
GRANT CREATE ON SCHEMA public TO tapams_migrate;

-- 运行身份能识别新建的模式，但不能建表。具体表、序列权限随业务迁移逐项授予。
ALTER DEFAULT PRIVILEGES FOR ROLE tapams_migrate
    GRANT USAGE ON SCHEMAS TO tapams_api, tapams_worker;
COMMIT;
