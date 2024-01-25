#!/bin/bash

SETUP_LOCKFILE="init_data_dir.lock"
if [ -f "${SETUP_LOCKFILE}" ]; then
    echo -e "\n\n Skip GeoServer init - already done\n\n"
    exit 0
fi

if [ "${DEBUG}" ]; then
    set -e
    set -x
fi

echo -e "\n\nStarting init of GeoServer data dir\n\n"



echo Defining VARS...
GEOSERVER_API_URL="${GEOSERVER_API_URL:-http://localhost:8085/geoserver/rest}"
GEOSERVER_WORKSPACE="${GEOSERVER_WORKSPACE:-KalaMaps}"
GEOSERVER_USER="${GEOSERVER_USER:-kalaMaps}"
GEOSERVER_PASSWORD="${GEOSERVER_PASSWORD:-changeme}"
# FILE_PATH="/tmp/conf/"
# cd $FILE_PATH

echo Loading payloads...
WORKSPACE_PAYLOAD=$(cat kalaMaps_workspace.json)
DATASTORE_PAYLOAD=$(cat kalaMaps_datastore.xml)


# API Request to GeoServer to create a new workspace
echo Creating Geoserver Workspace...
curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: text/xml" \
     -d "$WORKSPACE_PAYLOAD" \
     "${GEOSERVER_API_URL}/workspaces/"


# API Request to GeoServer to create a new datastore
echo Creating new Geoserver Datastore
curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: text/xml" \
     -d "$DATASTORE_PAYLOAD" \
     "${GEOSERVER_API_URL}/workspaces/${GEOSERVER_WORKSPACE}/datastores"


# Loop through each .sld file and create a new Style
for FILE in *.sld; do
    echo "Placing Style $FILE in Geoserver"
    STYLE_PAYLOAD=$(cat "$FILE")
    curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: application/vnd.ogc.sld+xml" \
         -d "$STYLE_PAYLOAD" \
         "${GEOSERVER_API_URL}/styles"
done

# Loop through each kalaMaps_featuretype_* file and create a new Layer
for FILE in kalaMaps_featuretype_*.xml; do
    echo "Creating Map Layer in Geoserver for $FILE"
    FEATURETYPE_PAYLOAD=$(cat "$FILE")
    curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: text/xml" \
         -d "$FEATURETYPE_PAYLOAD" \
         "${GEOSERVER_API_URL}/workspaces/${GEOSERVER_WORKSPACE}/datastores/kalaMaps_traccar_db/featuretypes"
done


# Put lock file to make sure data directory is not reinitialized on restart
#touch ${SETUP_LOCKFILE}
