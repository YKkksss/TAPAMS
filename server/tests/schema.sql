-- 仅在独立验证库用有权切换角色的管理员执行。测试不提交任何业务记录。
\set ON_ERROR_STOP on
BEGIN;

DO $$
BEGIN
    IF (SELECT count(*) FROM pg_tables WHERE schemaname = 'app') <> 56
       OR (SELECT count(*) FROM pg_class WHERE relnamespace = 'app'::regnamespace
           AND relkind = 'r' AND relrowsecurity AND relforcerowsecurity) <> 53 THEN
        RAISE EXCEPTION '基线表数量或行级安全配置不符';
    END IF;
    IF EXISTS (SELECT FROM pg_class WHERE relnamespace='app'::regnamespace AND relkind='r'
        AND relname NOT IN ('organizations','users') AND (NOT relrowsecurity OR (NOT relforcerowsecurity AND relname<>'outbox_events'))) THEN
        RAISE EXCEPTION '业务表行级安全缺失';
    END IF;
    IF has_table_privilege('tapams_worker','app.sessions','SELECT')
       OR has_table_privilege('tapams_worker','app.account_credentials','SELECT')
       OR has_any_column_privilege('tapams_worker','app.members','UPDATE')
       OR has_any_column_privilege('tapams_api','app.audit_events','UPDATE')
       OR has_table_privilege('tapams_api','app.reviews','DELETE') THEN
        RAISE EXCEPTION '运行账号越权';
    END IF;
END $$;

INSERT INTO app.organizations (id, code, name, timezone, state) VALUES
    ('00000000-0000-0000-0000-000000000001','verify-a','甲','Asia/Bangkok','active'),
    ('00000000-0000-0000-0000-000000000002','verify-b','乙','Asia/Bangkok','active');

SET LOCAL ROLE tapams_api;
DO $$
DECLARE
    a uuid := '00000000-0000-0000-0000-000000000001';
    b uuid := '00000000-0000-0000-0000-000000000002';
    batch uuid := gen_random_uuid();
    other_batch uuid := gen_random_uuid();
    step uuid := gen_random_uuid();
    src uuid := gen_random_uuid();
    design uuid := gen_random_uuid();
    ver uuid := gen_random_uuid();
    asset uuid := gen_random_uuid();
BEGIN
    PERFORM set_config('app.org_id', b::text, true);
    INSERT INTO app.batches (id,org_id,kind,request_key,request_hash,selection,state)
        VALUES (other_batch,b,'upload','same','\x01','{}','created');
    PERFORM set_config('app.org_id', '', true);
    IF EXISTS (SELECT FROM app.batches) THEN RAISE EXCEPTION '无上下文时泄露数据'; END IF;

    PERFORM set_config('app.org_id', a::text, true);
    INSERT INTO app.batches (id,org_id,kind,request_key,request_hash,selection,state)
        VALUES (batch,a,'upload','same','\x01','{}','created');
    IF (SELECT count(*) FROM app.batches) <> 1 THEN RAISE EXCEPTION '组织未隔离'; END IF;
    BEGIN
        INSERT INTO app.batches (id,org_id,kind,request_key,request_hash,selection,state)
            VALUES (gen_random_uuid(),b,'upload','forbidden','\x01','{}','created');
        RAISE EXCEPTION '允许跨组织写入';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        INSERT INTO app.steps (id,org_id,batch_id,step_key,kind,executor,state,input)
            VALUES (step,a,other_batch,'one','upload','cloud','queued','{}');
        RAISE EXCEPTION '允许跨组织外键';
    EXCEPTION WHEN foreign_key_violation THEN NULL;
    END;

    INSERT INTO app.steps (id,org_id,batch_id,step_key,kind,executor,state,input,generation)
        VALUES (step,a,batch,'one','upload','cloud','running','{}',1);
    INSERT INTO app.step_attempts (id,org_id,step_id,attempt_no,worker_key,lease_digest,lease_until,state,started_at)
        VALUES (gen_random_uuid(),a,step,1,'worker-a','\x01',now()+interval '1 minute','running',now());
    BEGIN
        INSERT INTO app.step_attempts (id,org_id,step_id,attempt_no,worker_key,lease_digest,lease_until,state,started_at)
            VALUES (gen_random_uuid(),a,step,2,'worker-b','\x02',now()+interval '1 minute','running',now());
        RAISE EXCEPTION '同一步骤出现两个运行中尝试';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;

    INSERT INTO app.source_items (id,org_id,channel,source_key,batch_id,route,captured_at,metadata)
        VALUES (src,a,'upload','test',batch,'direct',now(),'{}');
    INSERT INTO app.designs (id,org_id,source_id,origin) VALUES (design,a,src,'uploaded');
    INSERT INTO app.design_versions (id,org_id,design_id,version_no,face_mode,state)
        VALUES (ver,a,design,1,'pair','draft');
    INSERT INTO app.assets (id,org_id,kind,bucket,object_key,state,sha256,size_bytes,mime_type,width_px,height_px,verified_at)
        VALUES (asset,a,'print_art','verify','test.png','ready',decode(repeat('ab',32),'hex'),1,'image/png',10,10,now());
    INSERT INTO app.design_faces (id,org_id,design_version_id,side,art_asset_id,quality)
        VALUES (gen_random_uuid(),a,ver,'front',asset,'{}');
    BEGIN
        UPDATE app.design_versions SET state = 'ready' WHERE id = ver;
        RAISE EXCEPTION '缺少背面时不应就绪';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    INSERT INTO app.design_faces (id,org_id,design_version_id,side,art_asset_id,quality)
        VALUES (gen_random_uuid(),a,ver,'back',asset,'{}');
    UPDATE app.design_versions SET state = 'ready' WHERE id = ver;
    BEGIN
        UPDATE app.design_faces SET quality = '{"v":2}' WHERE design_version_id = ver;
        RAISE EXCEPTION '不允许覆盖已就绪印面';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
END $$;
SET LOCAL ROLE tapams_worker;
DO $$
BEGIN
    IF (SELECT count(*) FROM app.steps) <> 1 THEN RAISE EXCEPTION 'Worker 无法读取本组织任务'; END IF;
    IF EXISTS (SELECT FROM app.batches WHERE org_id <> current_setting('app.org_id')::uuid)
        THEN RAISE EXCEPTION 'Worker 读到其他组织数据'; END IF;
END $$;
ROLLBACK;
