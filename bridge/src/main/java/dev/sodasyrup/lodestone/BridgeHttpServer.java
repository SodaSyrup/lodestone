package dev.sodasyrup.lodestone;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import io.netty.bootstrap.ServerBootstrap;
import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.Channel;
import io.netty.channel.ChannelFutureListener;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelInitializer;
import io.netty.channel.SimpleChannelInboundHandler;
import io.netty.channel.group.DefaultChannelGroup;
import io.netty.channel.nio.NioEventLoopGroup;
import io.netty.channel.socket.SocketChannel;
import io.netty.channel.socket.nio.NioServerSocketChannel;
import io.netty.handler.codec.http.DefaultFullHttpResponse;
import io.netty.handler.codec.http.FullHttpRequest;
import io.netty.handler.codec.http.HttpHeaderNames;
import io.netty.handler.codec.http.HttpMethod;
import io.netty.handler.codec.http.HttpObjectAggregator;
import io.netty.handler.codec.http.HttpResponseStatus;
import io.netty.handler.codec.http.HttpServerCodec;
import io.netty.handler.codec.http.HttpVersion;
import io.netty.handler.codec.http.QueryStringDecoder;
import io.netty.handler.codec.http.websocketx.CloseWebSocketFrame;
import io.netty.handler.codec.http.websocketx.PingWebSocketFrame;
import io.netty.handler.codec.http.websocketx.PongWebSocketFrame;
import io.netty.handler.codec.http.websocketx.TextWebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketFrame;
import io.netty.handler.codec.http.websocketx.WebSocketServerHandshaker;
import io.netty.handler.codec.http.websocketx.WebSocketServerHandshakerFactory;
import io.netty.util.concurrent.ImmediateEventExecutor;
import net.minecraft.ChatFormatting;
import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.TextColor;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.phys.Vec2;
import net.minecraft.world.phys.Vec3;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

final class BridgeHttpServer {
    private static final Gson JSON = new Gson();
    private static final String LOOPBACK = "127.0.0.1";

    private final String loader;
    private final Path connectionFile;
    private final String token;
    private final NioEventLoopGroup loop = new NioEventLoopGroup(1);
    private final DefaultChannelGroup channels = new DefaultChannelGroup(ImmediateEventExecutor.INSTANCE, true);
    private final DefaultChannelGroup subscribers = new DefaultChannelGroup(ImmediateEventExecutor.INSTANCE, true);
    private final AtomicBoolean reloading = new AtomicBoolean();
    private boolean published;

    private BridgeHttpServer(String loader, Path instancePath) {
        this.loader = loader;
        this.connectionFile = instancePath.resolve(".lodestone/bridge.json");
        byte[] random = new byte[32];
        new SecureRandom().nextBytes(random);
        this.token = HexFormat.of().formatHex(random);
    }

    static BridgeHttpServer open(String loader, Path gameDirectory) throws IOException {
        Path instancePath = gameDirectory.toAbsolutePath().normalize();
        var bridge = new BridgeHttpServer(loader, instancePath);
        try {
            Channel listener = new ServerBootstrap().group(bridge.loop).channel(NioServerSocketChannel.class)
                    .childHandler(new ChannelInitializer<SocketChannel>() {
                        @Override
                        protected void initChannel(SocketChannel channel) {
                            bridge.channels.add(channel);
                            channel.pipeline().addLast(new HttpServerCodec(), new HttpObjectAggregator(8192),
                                    bridge.new RequestHandler());
                        }
                    }).bind(new InetSocketAddress(LOOPBACK, 0)).syncUninterruptibly().channel();
            bridge.channels.add(listener);
            int port = ((InetSocketAddress) listener.localAddress()).getPort();
            bridge.publish(new Connection(port, bridge.token, LodestoneBridge.MINECRAFT_VERSION, loader,
                    instancePath.toString()));
            LodestoneBridge.LOGGER.info("Lodestone Bridge listening on {}:{}", LOOPBACK, port);
            return bridge;
        } catch (Exception error) {
            bridge.close();
            throw error;
        }
    }

    private void publish(Connection connection) throws IOException {
        Path directory = Files.createDirectories(connectionFile.getParent());
        Path temporary = Files.createTempFile(directory, "bridge-", ".json");
        try {
            Files.writeString(temporary, JSON.toJson(connection));
            Files.move(temporary, connectionFile, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            published = true;
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    void close() {
        channels.close();
        subscribers.close();
        loop.shutdownGracefully(0, 5, TimeUnit.SECONDS);
        if (published) {
            try {
                var connection = JSON.fromJson(Files.readString(connectionFile), Connection.class);
                if (connection != null && token.equals(connection.token())) {
                    Files.deleteIfExists(connectionFile);
                }
            } catch (java.nio.file.NoSuchFileException ignored) {
                // The connection file is already gone.
            } catch (IOException | JsonParseException error) {
                LodestoneBridge.LOGGER.warn("Could not remove Lodestone Bridge connection file", error);
            }
        }
    }

    private record Connection(int port, String token, String minecraftVersion, String loader, String instancePath) {
    }

    private record CommandResult(boolean ok, String command, List<String> output) {
    }

    private record ReloadRequest(String requestId, String scope) {
    }

    private record ReloadResult(String requestId, String scope, boolean success, List<String> errors) {
    }

    private record Event(String type, Object payload) {
    }

    private final class RequestHandler extends SimpleChannelInboundHandler<FullHttpRequest> {
        @Override
        protected void channelRead0(ChannelHandlerContext context, FullHttpRequest request) {
            if (!request.decoderResult().isSuccess()) {
                respond(context, HttpResponseStatus.BAD_REQUEST, Map.of("error", "Invalid HTTP request"));
                return;
            }
            QueryStringDecoder uri = new QueryStringDecoder(request.uri());
            String path;
            try {
                path = uri.path();
            } catch (IllegalArgumentException error) {
                respond(context, HttpResponseStatus.BAD_REQUEST, Map.of("error", "Invalid request path"));
                return;
            }
            boolean queryAuth = path.equals("/events") || path.equals("/api/icon");
            String authorization = request.headers().get(HttpHeaderNames.AUTHORIZATION);
            boolean valid = authorization != null && authorization.startsWith("Bearer ")
                    && matches(authorization.substring(7));
            if (!valid && !(queryAuth && validQueryToken(uri))) {
                respond(context, HttpResponseStatus.UNAUTHORIZED, Map.of("error", "Invalid bridge token"));
                return;
            }

            HttpMethod method = request.method();
            switch (path) {
                case "/api/health" -> {
                    if (requireMethod(context, method, HttpMethod.GET)) {
                        respond(context, HttpResponseStatus.OK, Map.of("ok", true,
                                "protocolVersion", LodestoneBridge.PROTOCOL_VERSION,
                                "minecraftVersion", LodestoneBridge.MINECRAFT_VERSION,
                                "loader", loader, "worldLoaded", LodestoneBridge.server != null,
                                "worldGeneration", LodestoneBridge.worldGeneration()));
                    }
                }
                case "/api/snapshot" -> {
                    if (requireMethod(context, method, HttpMethod.GET)) {
                        complete(context, snapshot());
                    }
                }
                case "/api/icon" -> {
                    if (requireMethod(context, method, HttpMethod.GET)) {
                        handleIcon(context, uri);
                    }
                }
                case "/api/command" -> {
                    if (requireMethod(context, method, HttpMethod.POST)) {
                        handleCommand(context, request.content().toString(StandardCharsets.UTF_8));
                    }
                }
                case "/api/quit" -> {
                    if (requireMethod(context, method, HttpMethod.POST)) {
                        handleQuit(context);
                    }
                }
                case "/api/reload" -> {
                    if (requireMethod(context, method, HttpMethod.POST)) {
                        handleReload(context, request.content().toString(StandardCharsets.UTF_8));
                    }
                }
                case "/events" -> {
                    if (requireMethod(context, method, HttpMethod.GET)) {
                        upgrade(context, request);
                    }
                }
                default -> respond(context, HttpResponseStatus.NOT_FOUND, Map.of("error", "Unknown endpoint"));
            }
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext context, Throwable error) {
            context.close();
        }
    }

    private boolean validQueryToken(QueryStringDecoder uri) {
        try {
            var tokens = uri.parameters().getOrDefault("token", List.of());
            return tokens.size() == 1 && matches(tokens.getFirst());
        } catch (IllegalArgumentException error) {
            return false;
        }
    }

    private boolean matches(String candidate) {
        return MessageDigest.isEqual(token.getBytes(StandardCharsets.US_ASCII),
                candidate.getBytes(StandardCharsets.UTF_8));
    }

    private void upgrade(ChannelHandlerContext context, FullHttpRequest request) {
        int port = ((InetSocketAddress) context.channel().localAddress()).getPort();
        var factory = new WebSocketServerHandshakerFactory("ws://" + LOOPBACK + ":" + port + "/events",
                null, false, 8192);
        var handshaker = factory.newHandshaker(request);
        if (handshaker == null) {
            WebSocketServerHandshakerFactory.sendUnsupportedVersionResponse(context.channel())
                    .addListener(ChannelFutureListener.CLOSE);
            return;
        }
        handshaker.handshake(context.channel(), request).addListener((ChannelFutureListener) future -> {
            if (future.isSuccess()) {
                context.pipeline().replace(context.handler(), "events", new EventHandler(handshaker));
                subscribers.add(context.channel());
            } else {
                context.close();
            }
        });
    }

    private static final class EventHandler extends SimpleChannelInboundHandler<WebSocketFrame> {
        private final WebSocketServerHandshaker handshaker;

        private EventHandler(WebSocketServerHandshaker handshaker) {
            this.handshaker = handshaker;
        }

        @Override
        protected void channelRead0(ChannelHandlerContext context, WebSocketFrame frame) {
            if (frame instanceof PingWebSocketFrame) {
                context.writeAndFlush(new PongWebSocketFrame(frame.content().retain()));
            } else if (frame instanceof CloseWebSocketFrame close) {
                handshaker.close(context.channel(), close.retain());
            }
        }

        @Override
        public void exceptionCaught(ChannelHandlerContext context, Throwable error) {
            context.close();
        }
    }

    private static boolean requireMethod(ChannelHandlerContext context, HttpMethod actual, HttpMethod expected) {
        if (actual.equals(expected)) {
            return true;
        }
        respond(context, HttpResponseStatus.METHOD_NOT_ALLOWED, Map.of("error", "Use " + expected));
        return false;
    }

    private static void respond(ChannelHandlerContext context, HttpResponseStatus status, Object body) {
        respond(context, status, "application/json; charset=utf-8",
                Unpooled.copiedBuffer(JSON.toJson(body), StandardCharsets.UTF_8));
    }

    private static void respond(ChannelHandlerContext context, HttpResponseStatus status,
                                String contentType, ByteBuf content) {
        if (!context.channel().isActive()) {
            content.release();
            return;
        }
        var response = new DefaultFullHttpResponse(HttpVersion.HTTP_1_1, status, content);
        response.headers().set(HttpHeaderNames.CONTENT_TYPE, contentType);
        response.headers().setInt(HttpHeaderNames.CONTENT_LENGTH, content.readableBytes());
        response.headers().set(HttpHeaderNames.CONNECTION, "close");
        response.headers().set(HttpHeaderNames.CACHE_CONTROL, "no-store");
        context.writeAndFlush(response).addListener(ChannelFutureListener.CLOSE);
    }

    private void complete(ChannelHandlerContext context, CompletableFuture<?> result) {
        result.whenCompleteAsync((body, error) -> {
            if (error == null) {
                respond(context, HttpResponseStatus.OK, body);
            } else {
                String message = reportError(error);
                respond(context, HttpResponseStatus.INTERNAL_SERVER_ERROR, Map.of("error", message));
            }
        }, context.executor());
    }

    private CompletableFuture<BridgeSnapshot> snapshot() {
        var server = LodestoneBridge.server;
        var client = LodestoneBridge.client;
        if (server == null) {
            if (client != null) {
                return onThread(client.executor(),
                        () -> BridgeSnapshot.capture(loader, null, BridgeSnapshot.captureClientItems()));
            }
            return CompletableFuture.completedFuture(BridgeSnapshot.capture(loader, null, null));
        }
        CompletableFuture<List<BridgeSnapshot.Item>> items = client == null
                ? CompletableFuture.completedFuture(null)
                : onThread(client.executor(), BridgeSnapshot::captureClientItems);
        return items.thenCompose(clientItems -> onThread(server, () -> {
            if (LodestoneBridge.server != server) {
                throw new IllegalStateException("The level stopped before the snapshot");
            }
            return BridgeSnapshot.capture(loader, server, clientItems);
        }));
    }

    private static void handleIcon(ChannelHandlerContext context, QueryStringDecoder uri) {
        ResourceLocation item;
        try {
            var values = uri.parameters().getOrDefault("item", List.of());
            item = values.size() == 1 && !values.getFirst().isEmpty()
                    ? ResourceLocation.tryParse(values.getFirst()) : null;
        } catch (IllegalArgumentException error) {
            item = null;
        }
        if (item == null || item.getPath().isEmpty()) {
            respond(context, HttpResponseStatus.BAD_REQUEST, Map.of("error", "Invalid item ID"));
            return;
        }
        var client = LodestoneBridge.client;
        if (client == null) {
            respond(context, HttpResponseStatus.NOT_FOUND, Map.of("error", "No item icon available"));
            return;
        }
        var id = item;
        onThread(client.executor(), () -> LodestoneBridge.client == client ? client.iconRenderer().apply(id) : null)
                .whenCompleteAsync((png, error) -> {
                    if (error != null || png == null) {
                        respond(context, HttpResponseStatus.NOT_FOUND, Map.of("error", "No item icon available"));
                    } else {
                        respond(context, HttpResponseStatus.OK, "image/png", Unpooled.wrappedBuffer(png));
                    }
                }, context.executor());
    }

    private void handleCommand(ChannelHandlerContext context, String body) {
        String command = null;
        try {
            var parsed = JsonParser.parseString(body);
            if (parsed.isJsonObject()) {
                command = stringValue(parsed.getAsJsonObject().get("command"));
            }
        } catch (JsonParseException ignored) {
            // Invalid JSON uses the same response as a missing command.
        }
        if (command != null) {
            command = command.strip();
            if (command.startsWith("/")) {
                command = command.substring(1).strip();
            }
        }
        if (command == null || command.isBlank() || command.length() > 2000) {
            respond(context, HttpResponseStatus.BAD_REQUEST,
                    Map.of("error", "Command must contain 1 to 2000 characters."));
            return;
        }
        var server = LodestoneBridge.server;
        if (server == null) {
            respond(context, HttpResponseStatus.CONFLICT, Map.of("error", "No world is currently loaded."));
            return;
        }
        String input = command;
        complete(context, onThread(server, () -> runCommand(server, input))
                .exceptionally(error -> new CommandResult(false, input, List.of(reportError(error)))));
    }

    private CommandResult runCommand(MinecraftServer server, String command) {
        if (LodestoneBridge.server != server) {
            throw new IllegalStateException("The level stopped before the command");
        }
        var capture = new CommandCapture();
        var level = server.overworld();
        var source = new CommandSourceStack(capture, Vec3.atLowerCornerOf(level.getSharedSpawnPos()),
                Vec2.ZERO, level, 4, "Lodestone", Component.literal("Lodestone"), server, null)
                .withCallback((success, result) -> capture.failed |= !success);
        try {
            server.getCommands().performPrefixedCommand(source, "/" + command);
        } catch (RuntimeException error) {
            capture.failed = true;
            capture.output.add(reportError(error));
        }
        return new CommandResult(!capture.failed, command, List.copyOf(capture.output));
    }

    private final class CommandCapture implements CommandSource {
        private final List<String> output = new ArrayList<>();
        private boolean failed;

        @Override
        public void sendSystemMessage(Component component) {
            // Minecraft wraps command failures in a red component, including parse failures.
            boolean failure = TextColor.fromLegacyFormat(ChatFormatting.RED).equals(component.getStyle().getColor());
            failed |= failure;
            append(component.getString(), failure);
            if (failure) {
                for (Component sibling : component.getSiblings()) {
                    var hover = sibling.getStyle().getHoverEvent();
                    if (hover != null) {
                        Component detail = hover.getValue(HoverEvent.Action.SHOW_TEXT);
                        if (detail != null) {
                            append(detail.getString(), true);
                        }
                    }
                }
            }
        }

        private void append(String message, boolean failure) {
            output.add(message);
            if (failure) {
                broadcast("log_error", Map.of("message", message));
            } else {
                broadcast("cli_output", Map.of("message", message, "stream", "stdout"));
            }
        }

        @Override
        public boolean acceptsSuccess() {
            return true;
        }

        @Override
        public boolean acceptsFailure() {
            return true;
        }

        @Override
        public boolean shouldInformAdmins() {
            return false;
        }
    }

    private static void handleQuit(ChannelHandlerContext context) {
        var client = LodestoneBridge.client;
        if (client == null) {
            respond(context, HttpResponseStatus.CONFLICT, Map.of("error", "No Minecraft client is available"));
            return;
        }
        respond(context, HttpResponseStatus.OK, Map.of("ok", true, "message", "Stopping Minecraft cleanly."));
        context.executor().schedule(() -> client.executor().execute(client.stop()), 100, TimeUnit.MILLISECONDS);
    }

    private void handleReload(ChannelHandlerContext context, String body) {
        ReloadRequest request = parseReload(body);
        if (request == null || request.requestId() == null || request.requestId().isBlank()
                || request.scope() == null || !List.of("SERVER_DATA", "CLIENT_ASSETS", "KUBEJS_SERVER",
                        "KUBEJS_CLIENT").contains(request.scope())) {
            respond(context, HttpResponseStatus.BAD_REQUEST, Map.of("error", "Invalid reload request"));
            return;
        }
        if (!reloading.compareAndSet(false, true)) {
            respond(context, HttpResponseStatus.CONFLICT, Map.of("error", "A reload is in progress"));
            return;
        }
        complete(context, reload(request));
    }

    private static ReloadRequest parseReload(String body) {
        try {
            var parsed = JsonParser.parseString(body);
            if (parsed.isJsonObject()) {
                var object = parsed.getAsJsonObject();
                return new ReloadRequest(stringValue(object.get("requestId")), stringValue(object.get("scope")));
            }
        } catch (JsonParseException error) {
            return null;
        }
        return null;
    }

    private static String stringValue(JsonElement value) {
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString()
                ? value.getAsString() : null;
    }

    private CompletableFuture<ReloadResult> reload(ReloadRequest request) {
        broadcast("reload_started", request);
        var reload = switch (request.scope()) {
            case "SERVER_DATA" -> reloadServer(false);
            case "KUBEJS_SERVER" -> reloadServer(true);
            case "KUBEJS_CLIENT" -> reloadClient(true);
            default -> reloadClient(false);
        };
        return reload.handleAsync((unused, error) -> {
            try {
                var cause = error instanceof CompletionException ? error.getCause() : error;
                var errors = cause instanceof ScriptReloadFailure failure ? failure.errors
                        : error == null ? List.<String>of() : List.of(reportError(error));
                var result = new ReloadResult(request.requestId(), request.scope(), errors.isEmpty(), errors);
                broadcast("reload_finished", result);
                return result;
            } finally {
                reloading.set(false);
            }
        }, loop.next());
    }

    private CompletableFuture<Void> reloadServer(boolean kubejs) {
        var server = LodestoneBridge.server;
        if (server == null) {
            return CompletableFuture.failedFuture(new IllegalStateException("No server level is loaded"));
        }
        return reloadBaseline().thenCompose(before -> onThread(server, () -> {
            if (LodestoneBridge.server != server) {
                throw new IllegalStateException("The level stopped before the reload");
            }
            if (kubejs && runKubeJsReload(server, "server_scripts")) {
                return CompletableFuture.<Void>completedFuture(null);
            }
            return server.reloadResources(server.getPackRepository().getSelectedIds());
        }).thenCompose(future -> future).thenCompose(unused -> diffAfterReload(before)));
    }

    private CompletableFuture<Void> reloadClient(boolean kubejs) {
        var client = LodestoneBridge.client;
        if (client == null) {
            return CompletableFuture.failedFuture(new IllegalStateException("No Minecraft client is available"));
        }
        var server = LodestoneBridge.server;
        return reloadBaseline().thenCompose(before -> {
            CompletableFuture<?> scripts = kubejs && server != null
                    ? onThread(server, () -> runKubeJsReload(server, "client_scripts"))
                    : CompletableFuture.completedFuture(null);
            return scripts.thenCompose(unused -> onThread(client.executor(), client.reload()))
                    .thenCompose(future -> future).thenCompose(unused -> diffAfterReload(before));
        });
    }

    private boolean runKubeJsReload(MinecraftServer server, String scripts) {
        if (server.getCommands().getDispatcher().getRoot().getChild("kubejs") == null) {
            return false;
        }
        var result = runCommand(server, "kubejs reload " + scripts);
        if (!result.ok()) {
            throw new ScriptReloadFailure(result);
        }
        return true;
    }

    private static final class ScriptReloadFailure extends RuntimeException {
        private final List<String> errors;

        ScriptReloadFailure(CommandResult result) {
            super("Command failed: " + result.command());
            errors = result.output().isEmpty() ? List.of(getMessage()) : result.output();
        }
    }

    private CompletableFuture<BridgeSnapshot> reloadBaseline() {
        return snapshot().exceptionally(error -> {
            reportError(error);
            return null;
        });
    }

    private CompletableFuture<Void> diffAfterReload(BridgeSnapshot before) {
        if (before == null) {
            return CompletableFuture.completedFuture(null);
        }
        return snapshot().thenAcceptAsync(after -> {
            String id = after.metadata().id();
            diff(id, "items", before.items(), after.items());
            diff(id, "tags", before.tags(), after.tags());
            diff(id, "recipes", before.recipes(), after.recipes());
        }, loop.next()).exceptionally(error -> {
            reportError(error);
            return null;
        });
    }

    private void diff(String snapshotId, String registry, List<? extends BridgeSnapshot.Entry> before,
                      List<? extends BridgeSnapshot.Entry> after) {
        var remaining = new TreeMap<String, BridgeSnapshot.Entry>();
        for (var entry : before) {
            remaining.put(entryKey(entry), entry);
        }
        List<String> added = new ArrayList<>();
        List<String> changed = new ArrayList<>();
        for (var entry : after) {
            var previous = remaining.remove(entryKey(entry));
            if (previous == null) {
                added.add(entry.id());
            } else if (!previous.equals(entry)) {
                changed.add(entry.id());
            }
        }
        if (!added.isEmpty() || !changed.isEmpty() || !remaining.isEmpty()) {
            var removed = remaining.values().stream().map(BridgeSnapshot.Entry::id).toList();
            broadcast("registry_diff", Map.of("snapshotId", snapshotId, "registry", registry,
                    "added", added, "changed", changed, "removed", removed));
        }
    }

    private static String entryKey(BridgeSnapshot.Entry entry) {
        return entry instanceof BridgeSnapshot.Tag tag ? tag.registry() + "/" + tag.id() : entry.id();
    }

    private String reportError(Throwable error) {
        while (error instanceof CompletionException && error.getCause() != null) {
            error = error.getCause();
        }
        LodestoneBridge.LOGGER.warn("Lodestone Bridge operation failed", error);
        String message = error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
        broadcast("log_error", Map.of("message", message));
        return message;
    }

    void worldChanged(boolean loaded) {
        broadcast("world_changed", Map.of("worldLoaded", loaded, "worldGeneration", LodestoneBridge.worldGeneration()));
    }

    private void broadcast(String type, Object payload) {
        subscribers.writeAndFlush(new TextWebSocketFrame(JSON.toJson(new Event(type, payload))), channel -> {
            if (!channel.isWritable()) {
                channel.close();
                return false;
            }
            return true;
        });
    }

    private static <T> CompletableFuture<T> onThread(Executor executor, Supplier<T> action) {
        try {
            return CompletableFuture.supplyAsync(action, executor).orTimeout(30, TimeUnit.SECONDS);
        } catch (RuntimeException error) {
            return CompletableFuture.failedFuture(error);
        }
    }
}
