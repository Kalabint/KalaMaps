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
GEOSERVER_API_URL="${GEOSERVER_API_URL:-http://localhost:8080/geoserver/rest}"
GEOSERVER_WORKSPACE="${GEOSERVER_WORKSPACE:-KalaMaps}"
GEOSERVER_USER="${GEOSERVER_USER:-kalaMaps}"
GEOSERVER_PASSWORD="${GEOSERVER_PASSWORD:-changeme}"
# FILE_PATH="/tmp/conf/"
# cd $FILE_PATH

echo Loading payloads...
WORKSPACE_PAYLOAD=$(cat kalaMaps_workspace.json)
DATASTORE_PAYLOAD=$(cat kalaMaps_datastore.xml)
FEATURETYPE_PAYLOAD=$(cat kalaMaps_featuretype.xml)
STYLE_A_PAYLOAD=$(cat Dot_Speed_based_colours_speed_adjusted.sld)
STYLE_B_PAYLOAD=$(cat Dot_Device_based_colors.sld)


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


# API Request to GeoServer to create a new Style
echo Placing Style A in Geoserver
curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: application/vnd.ogc.sld+xml" \
     -d "$STYLE_A_PAYLOAD" \
     "${GEOSERVER_API_URL}/styles"


# API Request to GeoServer to create a new Style
echo Placing Style B in Geoserver
curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: application/vnd.ogc.sld+xml" \
     -d "$STYLE_B_PAYLOAD" \
     "${GEOSERVER_API_URL}/styles"


# API Request to GeoServer to create a new Layer
echo Creating Map Layer in Geoserver
curl -v -u $GEOSERVER_USER:$GEOSERVER_PASSWORD -XPOST -H "Content-type: text/xml" \
     -d "$FEATURETYPE_PAYLOAD" \
     "${GEOSERVER_API_URL}/workspaces/${GEOSERVER_WORKSPACE}/datastores/kalaMaps_traccar_db/featuretypes"



# Put lock file to make sure data directory is not reinitialized on restart
#touch ${SETUP_LOCKFILE}
