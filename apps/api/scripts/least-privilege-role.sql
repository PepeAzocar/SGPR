-- Rol de aplicación de mínimos privilegios para GPR (PREPARADO, NO APLICADO).
-- Ejecutar como administrador del clúster, reemplazando :app_role, :app_password y :database.
-- La API deja de conectarse como superusuario: lee y escribe datos, pero no crea, altera ni borra
-- estructuras, no desactiva triggers y no ejecuta funciones de administración. Las migraciones siguen
-- ejecutándose con el usuario propietario, separado del usuario de la aplicación.
CREATE ROLE :app_role LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE :database TO :app_role;
GRANT USAGE ON SCHEMA public TO :app_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :app_role;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO :app_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO :app_role;
-- Objetos creados por migraciones futuras (con el usuario propietario) quedan disponibles para la aplicación.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :app_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO :app_role;
-- La tabla de migraciones no se modifica desde la aplicación.
REVOKE INSERT, UPDATE, DELETE ON "_prisma_migrations" FROM :app_role;
