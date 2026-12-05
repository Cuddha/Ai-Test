# 基础镜像可替换：国内拉不动 python:3.12-slim 时，在 .env 里指定镜像代理
# 例如 PYTHON_IMAGE=swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/python:3.12-slim
#
# 注意：必须锁定 bookworm。
# python:3.12-slim 浮动标签现在指向 Debian 13 (trixie)，该源里已没有 openjdk-17，
# 会导致 apt-get install openjdk-17-jdk-headless 直接 exit 100（Unable to locate package）。
ARG PYTHON_IMAGE=python:3.12-slim-bookworm
FROM ${PYTHON_IMAGE}

# 换成国内镜像源（兼容 deb822 新格式和老的 sources.list）
RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    if [ -f /etc/apt/sources.list ]; then \
      sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list; \
    fi

# 判题需要 C / C++ 编译器与 JDK（Java 用 javac 编译、java 运行）
# 用 openjdk-17 | openjdk-21 自动回退，避免基础镜像换发行版版本后又装不上
RUN apt-get update \
    && (apt-get install -y --no-install-recommends gcc g++ openjdk-17-jdk-headless \
        || apt-get install -y --no-install-recommends gcc g++ openjdk-21-jdk-headless) \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    -i https://pypi.tuna.tsinghua.edu.cn/simple

COPY . .

RUN chmod +x entrypoint.sh

EXPOSE 8000

ENTRYPOINT ["./entrypoint.sh"]
