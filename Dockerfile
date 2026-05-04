FROM node:20-alpine

RUN apk add --no-cache zip

WORKDIR /work
COPY . /work

CMD ["sh", "/work/scripts/build.sh"]
