#ifndef WINDOWSMEDIAWATCHER_H
#define WINDOWSMEDIAWATCHER_H

#include <QObject>
#include <QTimer>

#include <atomic>
#include <thread>

class WindowsMediaWatcher : public QObject
{
    Q_OBJECT

public:
    explicit WindowsMediaWatcher(QObject *parent = nullptr);
    ~WindowsMediaWatcher() override;

    void start();

signals:
    void mediaTextChanged(const QString &text);

private:
    void poll();

    QTimer m_timer;
    QString m_lastText;
    std::atomic_bool m_running{false};
    std::thread m_workerThread;
};

#endif // WINDOWSMEDIAWATCHER_H
