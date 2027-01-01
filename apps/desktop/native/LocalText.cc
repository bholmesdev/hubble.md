#include <napi.h>
#include <fcntl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>
#include <algorithm>
#include <cerrno>
#include <memory>

// The policy is thread-local. Keep the stat, open and all reads on one
// worker, then restore its policy before handing it back to libuv.
class LocalText : public Napi::AsyncWorker {
    Napi::Promise::Deferred deferred;
    std::string path, bytes;
    size_t limit;
    bool whole, available = false;

    bool readLocal() {
        struct stat info;
        if (stat(path.c_str(), &info) || !S_ISREG(info.st_mode) ||
            (info.st_flags & SF_DATALESS)) return false;

        int fd = open(path.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
        if (fd < 0) return false;
        struct Close { int fd; ~Close() { close(fd); } } closeFile{fd};
        if (fstat(fd, &info) || !S_ISREG(info.st_mode) ||
            (info.st_flags & SF_DATALESS) || (whole && info.st_size > static_cast<off_t>(limit))) return false;

        // Read one extra byte to detect files growing past the search limit.
        const size_t capacity = limit + (whole ? 1 : 0);
        char buffer[16384];
        while (bytes.size() < capacity) {
            auto count = read(fd, buffer, std::min(sizeof(buffer), capacity - bytes.size()));
            if (count == 0) break;
            if (count < 0) {
                if (errno == EINTR) continue;
                return false;
            }
            bytes.append(buffer, count);
        }
        return bytes.size() <= limit;
    }

    void Execute() override {
        constexpr int kind = IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES;
        constexpr int scope = IOPOL_SCOPE_THREAD;
        const int previous = getiopolicy_np(kind, scope);
        if (previous < 0 || setiopolicy_np(kind, scope, IOPOL_MATERIALIZE_DATALESS_FILES_OFF)) {
            SetError("Could not disable cloud downloads");
            return;
        }
        struct Restore {
            int previous;
            ~Restore() { setiopolicy_np(kind, scope, previous); }
        } restore{previous};
        available = readLocal();
    }

    void OnOK() override {
        if (available) deferred.Resolve(Napi::String::New(Env(), bytes));
        else deferred.Resolve(Env().Null());
    }
    void OnError(const Napi::Error& error) override { deferred.Reject(error.Value()); }

public:
    explicit LocalText(const Napi::CallbackInfo& args)
        : AsyncWorker(args.Env()), deferred(Napi::Promise::Deferred::New(args.Env())),
          path(args[0].As<Napi::String>().Utf8Value()),
          limit(args[1].As<Napi::Number>().Uint32Value()),
          whole(args[2].As<Napi::Boolean>().Value()) {}

    static Napi::Value run(const Napi::CallbackInfo& args) {
        auto job = std::make_unique<LocalText>(args);
        auto promise = job->deferred.Promise();
        if (job->path.find('\0') != std::string::npos) {
            throw Napi::TypeError::New(args.Env(), "Invalid file path");
        }
        job->Queue();
        job.release();
        return promise;
    }
};

Napi::Object init(Napi::Env env, Napi::Object exports) {
    exports.Set("read", Napi::Function::New(env, LocalText::run));
    return exports;
}
NODE_API_MODULE(local_text, init)
