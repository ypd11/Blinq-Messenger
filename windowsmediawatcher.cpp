#include "windowsmediawatcher.h"

#include <chrono>
#include <thread>

#if defined(Q_OS_WIN) && __has_include(<winrt/Windows.Foundation.h>) && __has_include(<winrt/Windows.Media.Control.h>) && __has_include(<winrt/base.h>)
#define BLINQ_HAS_CPPWINRT 1
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.Control.h>
#include <winrt/base.h>
#endif

namespace {
QString cleanMediaPart(const QString &text)
{
    QString result = text.trimmed();
    result.replace(QChar(0x2013), QLatin1Char('-'));
    result.replace(QChar(0x2014), QLatin1Char('-'));
    return result.simplified();
}

#ifdef BLINQ_HAS_CPPWINRT
QString fromHString(const winrt::hstring &text)
{
    return cleanMediaPart(QString::fromWCharArray(text.c_str()));
}
#endif
}

WindowsMediaWatcher::WindowsMediaWatcher(QObject *parent)
    : QObject(parent)
{
    m_timer.setInterval(3000);
    connect(&m_timer, &QTimer::timeout, this, &WindowsMediaWatcher::poll);
}

WindowsMediaWatcher::~WindowsMediaWatcher()
{
    m_running.store(false);
    m_timer.stop();

    if (m_workerThread.joinable()) {
        m_workerThread.join();
    }
}

void WindowsMediaWatcher::start()
{
#ifdef BLINQ_HAS_CPPWINRT
    if (m_workerThread.joinable()) {
        return;
    }

    m_running.store(true);
    m_workerThread = std::thread([this]() {
        try {
            // WinRT async operations using .get() must not block an STA thread.
            // This dedicated worker is initialized as MTA, leaving Qt's GUI
            // thread and its apartment untouched.
            winrt::init_apartment(winrt::apartment_type::multi_threaded);
        } catch (...) {
            m_running.store(false);
            return;
        }

        while (m_running.load()) {
            poll();

            // Check the stop flag frequently so destruction does not have to
            // wait for the full polling interval.
            for (int i = 0; i < 30 && m_running.load(); ++i) {
                std::this_thread::sleep_for(std::chrono::milliseconds(100));
            }
        }

        winrt::uninit_apartment();
    });
#else
    poll();
    m_timer.start();
#endif
}

void WindowsMediaWatcher::poll()
{
#ifdef BLINQ_HAS_CPPWINRT
    QString mediaText;
    try {
        using namespace winrt::Windows::Media::Control;
        const auto manager = GlobalSystemMediaTransportControlsSessionManager::RequestAsync().get();
        const auto session = manager.GetCurrentSession();
        if (session) {
            const auto playbackInfo = session.GetPlaybackInfo();
            if (playbackInfo
                && playbackInfo.PlaybackStatus() == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing) {
                const auto properties = session.TryGetMediaPropertiesAsync().get();
                const QString title = fromHString(properties.Title());
                QString artist = fromHString(properties.Artist());
                if (artist.isEmpty()) {
                    artist = fromHString(properties.AlbumArtist());
                }
                if (!title.isEmpty() && !artist.isEmpty()) {
                    mediaText = QStringLiteral("%1 - %2").arg(title, artist);
                } else if (!title.isEmpty()) {
                    mediaText = title;
                } else {
                    mediaText = fromHString(session.SourceAppUserModelId());
                }
            }
        }
    } catch (const winrt::hresult_error &) {
        mediaText.clear();
    } catch (...) {
        mediaText.clear();
    }

    if (mediaText != m_lastText) {
        m_lastText = mediaText;
        emit mediaTextChanged(mediaText);
    }
#endif
}
