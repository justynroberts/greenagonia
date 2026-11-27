# Greenagonia mobile storefront. Build from the repo root:
#   docker build -f mobile/Dockerfile -t greenagonia-mobile .
# Product and scenario data are taken from site/ so both sites share one source.
FROM nginx:1.27-alpine
COPY mobile/nginx.conf /etc/nginx/conf.d/default.conf
COPY mobile/index.html mobile/mobile.css mobile/mobile.js /usr/share/nginx/html/
COPY site/products.js site/scenarios.json /usr/share/nginx/html/
