FROM nginx:1.30.8-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf

# Solo se copian los archivos que usa la app
RUN rm -rf /usr/share/nginx/html/*
COPY index.html manifest.json sw.js /usr/share/nginx/html/
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js
COPY icons /usr/share/nginx/html/icons
