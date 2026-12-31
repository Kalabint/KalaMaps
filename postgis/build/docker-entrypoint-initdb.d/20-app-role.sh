#!/bin/bash
# A role for the services that is not superuser, for a stack open to the internet: a
# superuser can run programs and read files on the server. Runs once on a fresh volume,
# and only when KM_APP_USER names that role; POSTGRES_USER then stays with the server.
if [ -n "${KM_APP_USER:-}" ]; then
	# The extensions are the superuser's: an owner of the database cannot install all of
	# them. The pruner asks for btree_gist, so it is made here too.
	psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
		-v app="$KM_APP_USER" -v password="${KM_APP_PASSWORD:?}" -v db="$POSTGRES_DB" <<-'EOSQL' || exit 1
			CREATE ROLE :"app" LOGIN PASSWORD :'password'
				NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
			ALTER DATABASE :"db" OWNER TO :"app";
			ALTER SCHEMA public OWNER TO :"app";
			-- As 05-role-config.sh does for POSTGRES_USER.
			ALTER ROLE :"app" SET work_mem = '128MB';
			CREATE EXTENSION IF NOT EXISTS btree_gist;
			-- Every role may connect to every database unless that is taken away.
			SELECT format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', datname)
			FROM pg_database WHERE datname <> current_database() \gexec
		EOSQL
	# The superuser signs in through the server's own socket only, never over a network.
	sed -i "1i host all \"$POSTGRES_USER\" all reject" "$PGDATA/pg_hba.conf" || exit 1
fi
