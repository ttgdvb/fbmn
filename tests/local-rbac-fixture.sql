-- Disposable local D1 fixtures only. Never execute on the hosted database.
INSERT INTO connections (id,facebook_user_id,name,user_token,expires,status,last_sync,scopes,last_error)
VALUES ('local-rbac-fixture','8880000000','[LOCAL TEST] Disconnected source','',NULL,'disconnected','2026-11-12T00:00:00Z','[]',NULL)
ON CONFLICT(id) DO NOTHING;
INSERT INTO pages (id,connection_id,name,tasks,token,selected,branch,status,last_sync)
VALUES ('8880000001','local-rbac-fixture','[LOCAL TEST] Page A','[]',NULL,0,'Local A','available','2026-11-12T00:00:00Z'),
('8880000002','local-rbac-fixture','[LOCAL TEST] Page B','[]',NULL,0,'Local B','available','2026-11-12T00:00:00Z'),
('8880000003','local-rbac-fixture','[LOCAL TEST] Unassigned Page','[]',NULL,0,'Local C','available','2026-11-12T00:00:00Z')
ON CONFLICT(id) DO NOTHING;
